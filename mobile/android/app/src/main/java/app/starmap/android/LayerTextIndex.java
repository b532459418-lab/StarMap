package app.starmap.android;

import java.util.Arrays;
import java.util.BitSet;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.function.BooleanSupplier;

/** Block-level trigram postings. Approximate matches (including stale bits
 * from edited rows) are always verified against the full current string. */
final class LayerTextIndex {
    private static final int SHIFT = 5;
    private static final int HASH_BITS = 13;
    private static final int BUCKETS = 1 << HASH_BITS;
    private final long[] commonKeys = new long[BUCKETS];
    private final BitSet[] common = new BitSet[BUCKETS];
    private final List<BitSet> selectedSlots = new java.util.ArrayList<>();
    private final int[] sequence;
    // References only. A scan of broad matches should touch the search
    // strings directly, without chasing each record and its other fields.
    private final String[] textByRow;
    private final String[] statusByRow;
    private final int words;
    private final long[] postings;
    private final long[] candidates;
    private final int[] scratch;

    private int built;

    LayerTextIndex(List<LayerItem> rows) {
        this(rows.size());
        append(rows);
    }

    LayerTextIndex(int size) {
        textByRow = new String[size];
        statusByRow = new String[size];
        // Bound the extra memory to ~3.1 MiB for 100k rows, and skip the
        // directory entirely on small layers or very large imports.
        words = size < 1024 || size > 400000 ? 0 : ((size - 1) >> (SHIFT + 6)) + 1;
        postings = new long[words * BUCKETS];
        candidates = new long[words];
        scratch = new int[size];
        sequence = new int[words == 0 ? 0 : size];
    }

    // Consume each row once while the WebView prepares the following page.
    // Only the directory of common keys is sampled. All matches stay exact.
    void append(List<LayerItem> rows) {
        int end = rows.size();
        if (end < built || end > textByRow.length) throw new IllegalArgumentException();
        if (words != 0 && built == 0) {
            if (end < 16) return;
            selectCommon(rows);
        }
        for (int i = built; i < end; i++) {
            LayerItem row = rows.get(i);
            textByRow[i] = row.getHay();
            statusByRow[i] = row.getStatus();
            if (words != 0) {
                sequence[i] = i;
                add(i, row);
            }
        }
        built = end;
    }

    // Exact postings for recurring short substrings. A sample bounds the
    // dictionary; a missing key or hash collision uses the normal scan.
    private static int slot(long key) {
        return (int) ((key * 0x9E3779B97F4A7C15L) >>> (64 - HASH_BITS));
    }

    private void selectCommon(List<LayerItem> rows) {
        Map<Long, Integer> frequency = new HashMap<>();
        for (int i = 0; i < 16; i++) {
            String text = rows.get(rows.size() * i / 16).getHay();
            HashSet<Long> seen = new HashSet<>();
            for (int j = 0; j < Math.min(192, text.length()); j++) {
                long key = 1;
                for (int k = j; k < Math.min(text.length(), j + 3); k++) {
                    key = (key << 16) | text.charAt(k);
                    if (seen.add(key)) frequency.merge(key, 1, Integer::sum);
                }
            }
        }
        frequency.entrySet().stream().filter(e -> e.getValue() >= 8)
            .sorted(Map.Entry.<Long, Integer>comparingByValue().reversed())
            .limit(128).forEach(e -> {
                long key = e.getKey();
                int bucket = slot(key);
                if (common[bucket] == null) {
                    commonKeys[bucket] = key;
                    common[bucket] = new BitSet(textByRow.length);
                    selectedSlots.add(common[bucket]);
                }
            });
    }

    private void mark(int pos, long key) {
        int bucket = slot(key);
        if (commonKeys[bucket] == key) common[bucket].set(pos);
    }

    private static int bucket(char a, char b, char c) {
        int h = (a * 257 + b) * 257 + c;
        return ((h * 0x9E3779B9) >>> (32 - HASH_BITS));
    }

    void replace(int pos, LayerItem row) {
        textByRow[pos] = row.getHay();
        statusByRow[pos] = row.getStatus();
        if (words == 0) return;
        for (BitSet ids : selectedSlots) ids.clear(pos);
        add(pos, row);
    }

    private void add(int pos, LayerItem row) {
        String text = row.getHay();
        int block = pos >> SHIFT;
        int word = block >>> 6;
        long flag = 1L << (block & 63);
        for (int j = 0; j < text.length(); j++) {
            char a = text.charAt(j);
            long single = 0x10000L | a;
            mark(pos, single);
            if (j + 1 >= text.length()) break;
            char b = text.charAt(j + 1);
            long pair = (single << 16) | b;
            mark(pos, pair);
            if (j + 2 >= text.length()) continue;
            char c = text.charAt(j + 2);
            mark(pos, (pair << 16) | c);
            postings[bucket(a, b, c) * words + word] |= flag;
        }
    }

    private LayerHits frequent(String term) {
        long key = 1;
        for (int i = 0; i < term.length(); i++) key = (key << 16) | term.charAt(i);
        int slot = slot(key);
        if (commonKeys[slot] != key) return null;
        BitSet selected = common[slot];
        int count = selected.cardinality();
        if (count == textByRow.length) return new LayerHits(null, count);
        int[] result = new int[count];
        int offset = 0;
        for (int first = selected.nextSetBit(0); first >= 0; ) {
            int end = selected.nextClearBit(first);
            System.arraycopy(sequence, first, result, offset, end - first);
            offset += end - first;
            first = selected.nextSetBit(end);
        }
        return new LayerHits(result, count);
    }

    LayerHits find(String term, String filter, LayerHits base, BooleanSupplier obsolete) {
        int count = 0;
        if (obsolete.getAsBoolean()) return null;
        if (term.length() <= 3 && "all".equals(filter)) {
            LayerHits quick = frequent(term);
            if (quick != null) return quick;
        }
        if (base != null && base.getCount() < 2048) {
            int[] ids = base.getPositions();
            for (int pos : ids) {
                if (textByRow[pos].indexOf(term) >= 0) scratch[count++] = pos;
            }
        } else {
            boolean all = "all".equals(filter);
            boolean narrow = words != 0 && term.length() >= 3;
            if (narrow) {
                Arrays.fill(candidates, -1L);
                // Starting at the end favors the newly typed characters.
                for (int j = term.length() - 1; j >= Math.max(2, term.length() - 32); j--) {
                    int offset = bucket(term.charAt(j-2), term.charAt(j-1), term.charAt(j)) * words;
                    for (int i = 0; i < words; i++) candidates[i] &= postings[offset + i];
                }
            }
            int groups = (textByRow.length + (1 << SHIFT) - 1) >>> SHIFT;
            for (int w = 0; w < (groups + 63) / 64; w++) {
                if (obsolete.getAsBoolean()) return null;
                long active = narrow ? candidates[w] : -1L;
                while (active != 0) {
                    int block = w * 64 + Long.numberOfTrailingZeros(active);
                    if (block >= groups) break;
                    active &= active - 1;
                    int pos = block << SHIFT;
                    int end = Math.min(textByRow.length, pos + (1 << SHIFT));
                    for (int i = pos; i < end; i++) {
                        if ((all || filter.equals(statusByRow[i])) && textByRow[i].indexOf(term) >= 0) {
                            scratch[count++] = i;
                        }
                    }
                }
            }
        }
        return new LayerHits(count == textByRow.length ? null : Arrays.copyOf(scratch, count), count);
    }
}
