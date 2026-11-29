#![windows_subsystem = "windows"]

use starmap_desktop_spike::want_to_go_bridge::{ServiceControl, WantToGoBridge, REPLY_PREFIX};
use std::{
    env,
    error::Error,
    fs::{self, File},
    io::{self, BufRead, BufReader, Write},
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::{Child, Command, ExitCode, Stdio},
    sync::{mpsc, Arc, Mutex},
    thread,
    time::{Duration, Instant},
};

struct Preview {
    child: Child,
    control: ServiceControl,
    want_to_go_bridge: Arc<WantToGoBridge>,
}

fn profile_root() -> Result<PathBuf, Box<dyn Error>> {
    let profile = match env::var_os("STARMAP_PACKAGE_PROFILE") {
        Some(override_path) => PathBuf::from(override_path),
        None => PathBuf::from(env::var_os("LOCALAPPDATA").ok_or("missing LOCALAPPDATA")?)
            .join("StarMap Desktop Prototype Data"),
    };
    if !profile.is_absolute() {
        return Err("the desktop profile must use an absolute directory".into());
    }
    Ok(profile)
}

impl Preview {
    fn start(install: &Path, profile: &Path) -> Result<Self, Box<dyn Error>> {
        let mut child = Command::new(install.join("runtime").join("node.exe"))
            .arg(install.join("desktop-service.mjs"))
            .arg(profile)
            .current_dir(install)
            .env_remove("NODE_OPTIONS")
            .env_remove("NODE_PATH")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(File::create(profile.join("local-service.log"))?)
            .creation_flags(0x08000000) // CREATE_NO_WINDOW
            .spawn()?;
        let control = Arc::new(Mutex::new(child.stdin.take()));
        let stdout = child.stdout.take().expect("stdout was piped");
        let pid = child.id();
        let (reply_sender, reply_receiver) = mpsc::channel();
        let want_to_go_bridge = Arc::new(WantToGoBridge::new(Arc::clone(&control), reply_receiver));
        let preview = Self {
            child,
            control,
            want_to_go_bridge,
        };
        let (ready_sender, ready) = mpsc::channel();
        thread::spawn(move || {
            let expected = format!("STARMAP_NODE_READY {pid}");
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if line == expected {
                    let _ = ready_sender.send(());
                } else if let Some(reply) = line.strip_prefix(REPLY_PREFIX) {
                    match serde_json::from_str(reply) {
                        Ok(reply) => {
                            let _ = reply_sender.send(reply);
                        }
                        Err(error) => eprintln!("[preview] Invalid desktop save reply: {error}"),
                    }
                } else {
                    eprintln!("[preview] {line}");
                }
            }
        });
        ready.recv_timeout(Duration::from_secs(45))?;
        println!("STARMAP_MANAGED_PID {pid}");
        io::stdout().flush()?;
        Ok(preview)
    }

    fn stop(&mut self) -> io::Result<()> {
        let control = self
            .control
            .lock()
            .map_err(|_| io::Error::other("Desktop service input lock failed"))?
            .take();
        if let Some(mut control) = control {
            let _ = control.write_all(b"close\n");
        }
        let deadline = Instant::now() + Duration::from_secs(10);
        while Instant::now() < deadline {
            if let Some(status) = self.child.try_wait()? {
                return if status.success() {
                    Ok(())
                } else {
                    Err(io::Error::other(format!("preview exited with {status}")))
                };
            }
            thread::sleep(Duration::from_millis(50));
        }
        self.child.kill()?;
        self.child.wait()?;
        Err(io::Error::new(
            io::ErrorKind::TimedOut,
            "preview needed forced shutdown",
        ))
    }
}

impl Drop for Preview {
    fn drop(&mut self) {
        if self.control.lock().is_ok_and(|control| control.is_some()) {
            let _ = self.stop();
        }
    }
}

fn main() -> Result<ExitCode, Box<dyn Error>> {
    let exe = env::current_exe()?;
    let install = exe.parent().ok_or("missing install directory")?;
    let profile = profile_root()?;
    if profile.starts_with(install) {
        return Err("the desktop profile must be outside the installation directory".into());
    }
    let webview = profile.join("webview");
    fs::create_dir_all(&webview)?;
    let version = fs::read_to_string(install.join("version.txt"))?;
    env::set_var("STARMAP_PACKAGE_VERSION", version.trim());
    env::set_var("STARMAP_SPIKE_WEBVIEW_PROFILE", webview);
    let mut preview = Preview::start(install, &profile)?;
    let result = starmap_desktop_spike::run_window(Some(Arc::clone(&preview.want_to_go_bridge)));
    preview.stop()?;
    Ok(ExitCode::from(result? as u8))
}
