// SPDX-License-Identifier: GPL-3.0-only
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.TimeUnit;
import java.util.stream.Collectors;

/**
 * Run with the worker's environment and compiled classpath (classes first).
 * java -cp <classpath> tests/PrismBridgeTest.java weights/epsilon-prism-v760 [gpu:0]
 */
public final class PrismBridgeTest {
    private static JsonObject row(String hand, String... events) {
        JsonObject row = new JsonObject();
        row.addProperty("seat", 0);
        JsonArray history = new JsonArray();
        JsonObject start = JsonParser.parseString("""
                {"type":"start_kyoku","bakaze":"E","kyoku":1,"honba":0,"kyotaku":0,
                 "oya":0,"dora_marker":"3p","tehais":[[],[],[],[]],"scores":[25000,25000,25000,25000]}
                """).getAsJsonObject();
        JsonArray tiles = start.getAsJsonArray("tehais").get(0).getAsJsonArray();
        for (String tile : hand.split(" ")) tiles.add(tile);
        require(tiles.size() == 13, "Test hand must have 13 tiles");
        history.add(start);
        // Both object and serialized string events must be accepted.
        for (String event : events) history.add(event);
        row.add("events", history);
        return row;
    }

    private static String draw(int seat, String tile) {
        return "{\"type\":\"tsumo\",\"actor\":" + seat + ",\"pai\":\"" + tile + "\"}";
    }

    private static String discard(int seat, String tile) {
        return "{\"type\":\"dahai\",\"actor\":" + seat
                + ",\"pai\":\"" + tile + "\",\"tsumogiri\":true}";
    }

    private static JsonArray fixtures() {
        String sample = "1m 2m 3m 4m 5mr 6m 1p 2p 3p 8s 8s E C";
        String ready = "1m 2m 3m 4m 5mr 6m 1p 2p 3p 8s 8s E E";
        String calls = "1m 2m 3m 4m 5mr 6m 1p 2p 3p 5p 5p 5pr C";
        String chi = "{\"type\":\"chi\",\"actor\":0,\"target\":3,\"pai\":\"4p\",\"consumed\":[\"3p\",\"5pr\"]}";
        JsonArray rows = new JsonArray();
        rows.add(row(sample, draw(0, "S")));
        rows.add(row(ready, draw(0, "6s")));
        rows.add(row(ready, draw(0, "E")));
        rows.add(row(calls, draw(0, "6s"), discard(0, "6s"), draw(1, "?"), discard(1, "5p")));
        rows.add(row(calls, draw(0,"5p")));
        rows.add(row(ready, draw(0,"W"), discard(0,"W"),
                "{\"type\":\"daiminkan\",\"actor\":1,\"target\":0,\"pai\":\"W\",\"consumed\":[\"W\",\"W\",\"W\"]}",
                draw(1,"?"), discard(1,"E"),
                "{\"type\":\"dora\",\"dora_marker\":\"1s\"}"));
        rows.add(row(sample, draw(0,"W"), discard(0,"W"), draw(1,"?"), discard(1,"F")));
        for (boolean called : List.of(false, true)) {
            JsonObject r = row(calls, draw(0,"W"), discard(0,"W"), draw(1,"?"), discard(1,"F"),
                    draw(2,"?"), discard(2,"9p"), draw(3,"?"), discard(3,"4p"));
            if (called) r.getAsJsonArray("events").add(chi);
            rows.add(r);
        }
        String pon = "{\"type\":\"pon\",\"actor\":0,\"target\":1,\"pai\":\"5p\",\"consumed\":[\"5p\",\"5p\"]}";
        rows.add(row(calls, draw(0,"W"), discard(0,"W"), draw(1,"?"), discard(1,"5p"),
                pon, "{\"type\":\"dahai\",\"actor\":0,\"pai\":\"C\",\"tsumogiri\":false}",
                draw(1,"?"), discard(1,"E"), draw(2,"?"), discard(2,"S"),
                draw(3,"?"), discard(3,"E"), draw(0,"4s")));
        JsonObject invalid = new JsonObject();
        invalid.addProperty("seat", -1);
        rows.add(invalid);
        return rows;
    }

    private static void require(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
    }

    private static JsonArray run(String checkpoint, String device, boolean original) throws Exception {
        String cp = System.getProperty("java.class.path");
        if (original) {
            // The released JAR's unmodified EncoderLayer must win class lookup.
            List<String> entries = new ArrayList<>(Arrays.asList(cp.split(File.pathSeparator)));
            Collections.reverse(entries);
            cp = String.join(File.pathSeparator, entries);
        }
        var process = new ProcessBuilder(
                Path.of(System.getProperty("java.home"), "bin", "java").toString(),
                "-Dprism.testPortableAttention=" + !original, "-cp", cp, "PrismBridge", checkpoint, device)
                .redirectError(ProcessBuilder.Redirect.INHERIT).start();
        try {
            var input = process.inputReader(StandardCharsets.UTF_8);
            String ready = input.readLine();
            require(ready != null && ready.contains("\"version\":760") && ready.contains("\"ready\":true"),
                    "Could not start worker: " + ready);
            try (var output = process.outputWriter(StandardCharsets.UTF_8)) {
                output.write(fixtures().toString());
                output.newLine();
            }
            String line = input.readLine();
            require(line != null && line.startsWith("PRISM:["), "Invalid response: " + line);
            require(process.waitFor(20, TimeUnit.SECONDS) && process.exitValue() == 0, "Worker failed");
            return JsonParser.parseString(line.substring("PRISM:".length())).getAsJsonArray();
        } finally {
            if (process.isAlive()) process.destroyForcibly();
        }
    }

    private static JsonArray actions(JsonElement result) {
        require(result.getAsJsonObject().has("actions"), "Decision failed: " + result);
        return result.getAsJsonObject().getAsJsonArray("actions");
    }

    private static void checkActions(JsonArray results) {
        List<String> expected = List.of("dahai", "reach", "hora", "pon daiminkan none", "ankan",
                "hora none", "none", "chi none", "dahai", "kakan");
        require(results.size() == expected.size() + 1, "Lost a row");
        for (int i = 0; i < expected.size(); i++) {
            JsonArray moves = actions(results.get(i));
            var types = moves.asList().stream()
                    .map(a -> a.getAsJsonObject().get("type").getAsString()).collect(Collectors.toSet());
            for (String type : expected.get(i).split(" ")) {
                require(types.contains(type), "Row " + i + " missing " + type + ": " + moves);
            }
        }
        require(results.get(expected.size()).getAsJsonObject().has("error"), "Invalid seat accepted");
    }

    private static void compare(JsonArray expected, JsonArray actual, String name) {
        checkActions(actual);
        double max = 0;
        int count = 0;
        for (int i = 0; i < expected.size() - 1; i++) {
            JsonArray left = actions(expected.get(i));
            JsonArray right = actions(actual.get(i));
            require(left.size() == right.size(), "Different action counts on row " + i);
            double referenceBest = Double.NEGATIVE_INFINITY;
            double actualBest = Double.NEGATIVE_INFINITY;
            double selectedValue = Double.NEGATIVE_INFINITY;
            for (int a = 0; a < left.size(); a++) {
                JsonObject x = left.get(a).getAsJsonObject().deepCopy();
                JsonObject y = right.get(a).getAsJsonObject().deepCopy();
                double reference = x.remove("score").getAsDouble();
                double predicted = y.remove("score").getAsDouble();
                double delta = Math.abs(reference - predicted);
                require(x.equals(y), "Different actions: " + x + " vs " + y);
                require(delta < 1e-5,
                        name + " score error for " + x + ": " + delta);
                referenceBest = Math.max(referenceBest, reference);
                if (predicted > actualBest) {
                    actualBest = predicted;
                    selectedValue = reference;
                }
                max = Math.max(max, delta);
                count++;
            }
            require(referenceBest - selectedValue <= 0.002, "Best move changed beyond near-tie on row " + i);
        }
        System.out.println(name + ": " + count + " actions, max absolute difference " + max);
    }

    public static void main(String[] args) throws Exception {
        JsonArray original = run(args[0], "cpu", true);
        checkActions(original);
        compare(original, run(args[0], "cpu", false), "Portable FP32 vs original FP32");
        if (args.length > 1) {
            compare(original, run(args[0], args[1], false), "GPU FP32 vs original FP32");
        }
    }
}
