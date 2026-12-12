// SPDX-License-Identifier: GPL-3.0-only
import ai.djl.Device;
import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import com.epsilon.client.riichi.MjaiRoundState;
import com.epsilon.core.Action;
import com.epsilon.core.GameState;
import com.epsilon.core.Hand;
import com.epsilon.core.Tile;
import com.epsilon.core.TurnEvent;
import com.epsilon.engine.ActionGenerator;
import com.epsilon.engine.EngineActionBuffer;
import com.epsilon.engine.PostCallDiscards;
import com.epsilon.network.NetworkDeviceResolver;
import com.epsilon.prism.config.settings.EpsilonSettings;
import com.epsilon.prism.observe.ObservationArena;
import com.epsilon.prism.observe.ObservationWriter;
import com.epsilon.prism.play.SnapshotScorer;
import com.epsilon.prism.policy.PolicyRequest;
import com.epsilon.prism.policy.PolicyService;
import com.epsilon.prism.run.PrismConfig;
import com.epsilon.prism.run.Snapshot;
import com.epsilon.spi.PolicyExecutionContext;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import org.slf4j.LoggerFactory;

/**
 * Local JSON-lines worker for the official Epsilon-Prism v760 JAR. Each decision
 * is reconstructed from one seat's MJAI history; no private wall is required.
 * A line contains an array of {seat, events}. Results stay in request order.
 */
public final class PrismBridge {
    private static final PrintStream OUTPUT = System.out;
    private static final String[] HONORS = {"E", "S", "W", "N", "P", "F", "C"};
    private final ActionGenerator generator = new ActionGenerator();
    private final ObservationWriter writer = new ObservationWriter();
    private final ObservationArena arena = new ObservationArena(4096);
    private final PolicyService policy;
    private final int maxBatch;

    private PrismBridge(PolicyService policy, int maxBatch) {
        this.policy = policy;
        this.maxBatch = maxBatch;
    }

    private static void reply(JsonElement value) {
        OUTPUT.println("PRISM:" + value);
        OUTPUT.flush();
    }

    private static JsonObject error(Throwable exception) {
        JsonObject out = new JsonObject();
        out.addProperty("error", exception.toString());
        return out;
    }

    public static void main(String[] args) throws Exception {
        // Reserve stdout for the protocol, including during DJL initialization.
        System.setOut(System.err);
        ((Logger) LoggerFactory.getLogger(org.slf4j.Logger.ROOT_LOGGER_NAME)).setLevel(Level.WARN);
        String spec = args.length > 1 ? args[1] : "cpu";
        Device device = (spec.equalsIgnoreCase("auto")
                ? NetworkDeviceResolver.preferred(1)
                : NetworkDeviceResolver.resolve("inference", spec, true)).asList().getFirst();
        var config = PrismConfig.fromSettings(EpsilonSettings.defaults());
        int maxBatch = device.isGpu() ? 64 : config.inferBatch();
        try (var execution = new PolicyExecutionContext(2, 1, 1);
             var policy = Snapshot.open(Path.of(args[0]), List.of(device), execution,
                     maxBatch, config.priorSettings(), config.inference());
             var input = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8))) {
            if (policy.version() != 760) {
                throw new IllegalArgumentException("Expected Epsilon-Prism v760, got v" + policy.version());
            }
            PrismBridge worker = new PrismBridge(policy, maxBatch);
            JsonObject ready = new JsonObject();
            ready.addProperty("device", device.isGpu() ? "gpu:" + device.getDeviceId() : "cpu");
            ready.addProperty("version", policy.version());
            ready.addProperty("ready", true);
            reply(ready);
            for (String line; (line = input.readLine()) != null;) {
                try {
                    reply(worker.evaluate(JsonParser.parseString(line).getAsJsonArray()));
                } catch (RuntimeException exception) {
                    reply(error(exception));
                }
            }
        }
    }

    private JsonArray evaluate(JsonArray rows) {
        JsonArray result = new JsonArray(rows.size());
        for (int start = 0; start < rows.size(); start += maxBatch) {
            arena.clear();
            var requests = new ArrayList<PolicyRequest>();
            var positions = new ArrayList<Integer>();
            int end = Math.min(start + maxBatch, rows.size());
            for (int index = start; index < end; index++) {
                try {
                    PolicyRequest request = prepare(rows.get(index).getAsJsonObject());
                    // The official reviewer gives a forced action score 0.
                    if (request.legal().size() == 1) {
                        request.scores = new float[] {0};
                        result.add(encode(request));
                    } else {
                        request.capture(writer, arena);
                        requests.add(request);
                        positions.add(index);
                        result.add(new JsonObject());
                    }
                } catch (RuntimeException invalid) {
                    result.add(error(invalid));
                }
            }
            if (requests.isEmpty()) continue;
            try {
                submit(requests);
                for (int i = 0; i < requests.size(); i++) {
                    result.set(positions.get(i), encode(requests.get(i)));
                }
            } catch (RuntimeException failed) {
                for (int index : positions) result.set(index, error(failed));
            }
        }
        return result;
    }

    private void submit(List<PolicyRequest> requests) {
        while (true) {
            var attempt = policy.tryAcquireIngress();
            if (attempt.acquired()) {
                policy.submit(requests, attempt.ingress()).join();
                return;
            }
            attempt.available().join();
        }
    }

    private PolicyRequest prepare(JsonObject row) {
        int seat = row.get("seat").getAsInt();
        if (seat < 0 || seat >= 4) throw new IllegalArgumentException("seat must be 0..3");
        JsonArray history = row.getAsJsonArray("events");
        var game = new MjaiRoundState(seat);
        var round = game.round();
        GameState state = round.state();
        // MjaiRoundState consumes an array of strings. Replay each boundary to
        // account for a declined legal ron before the next draw or call.
        var event = new JsonArray(1);
        for (JsonElement item : history) {
            TurnEvent previous = state.getTurnEvent();
            var status = previous instanceof TurnEvent.ResponseSource source && source.player() != seat
                    ? generator.ronStatus(state, seat, source) : null;
            event.add(item.isJsonPrimitive() ? item.getAsString() : item.toString());
            game.apply(event);
            event.remove(0);
            // A dora reveal on its own does not close the response window.
            if (status != null && state.getTurnEvent() != previous) {
                round.completeResponse(status, status.canRon(), Action.pass());
            }
        }
        if (game.roundNumber() != 1) throw new IllegalArgumentException("Expected one start_kyoku");
        EngineActionBuffer legal = new EngineActionBuffer();
        TurnEvent last = state.getTurnEvent();
        if (last instanceof TurnEvent.Draw draw && draw.player() == seat) {
            generator.generateTurnActionsInto(legal, state, seat, draw);
        } else if (last instanceof TurnEvent.ResponseSource source && source.player() != seat) {
            generator.generateResponseActionsInto(legal, state, seat, source);
            // Epsilon normally omits decision points where only a pass exists.
            if (legal.isEmpty()) legal.add(Action.pass());
        } else if (last == TurnEvent.None.INSTANCE && state.getCurrentPlayer() == seat
                && round.selfTiles().meldCount() > 0) {
            Hand hand = round.selfTiles();
            PostCallDiscards.generateInto(hand, hand.meld(hand.meldCount() - 1), legal);
        }
        if (legal.isEmpty()) throw new IllegalArgumentException("No decision for seat " + seat);
        return SnapshotScorer.request(state.publicObservation(seat), legal);
    }

    private static String tile(int id, boolean red) {
        return id >= 27 ? HONORS[id - 27] : Tile.name(id) + (red ? "r" : "");
    }

    private static JsonArray sameTiles(int id, int count, boolean red) {
        JsonArray tiles = new JsonArray(count);
        for (int i = 0; i < count; i++) tiles.add(tile(id, red && i == 0));
        return tiles;
    }

    private static JsonObject encode(PolicyRequest request) {
        JsonObject result = new JsonObject();
        JsonArray actions = new JsonArray();
        for (int i = 0; i < request.legal().size(); i++) {
            float score = request.scores[i];
            if (!Float.isFinite(score)) throw new IllegalStateException("Non-finite Prism score");
            JsonObject move = move(request, request.legal().get(i));
            move.addProperty("score", score);
            actions.add(move);
        }
        result.add("actions", actions);
        return result;
    }

    private static JsonObject move(PolicyRequest request, Action action) {
        JsonObject out = new JsonObject();
        int id = action.tileType();
        out.addProperty("actor", request.seat());
        out.addProperty("type", switch (action.type()) {
            case DAHAI -> "dahai";
            case RIICHI_DAHAI -> "reach";
            case PON -> "pon";
            case CHI -> "chi";
            case ANKAN -> "ankan";
            case KAKAN -> "kakan";
            case DAIMINKAN -> "daiminkan";
            case TSUMO_AGARI, RON_AGARI -> "hora";
            case PASS -> "none";
            case KYUSHU_KYUHAI -> "ryukyoku";
        });
        switch (action.type()) {
            case DAHAI, RIICHI_DAHAI -> {
                out.addProperty("pai", tile(id, action.usesAkaTileFromHand()));
                out.addProperty("tsumogiri", action.isTsumogiri());
            }
            case TSUMO_AGARI, RON_AGARI, CHI, PON, DAIMINKAN -> {
                var source = (TurnEvent.TileEvent) request.observation().turnEvent();
                out.addProperty("target", source.player());
                out.addProperty("pai", tile(source.tileType(), source.isAkaTile()));
                if (action.type() == Action.Type.CHI) {
                    JsonArray used = new JsonArray(2);
                    for (int t : action.chiTileTypes()) {
                        if (t != id) used.add(tile(t, action.usesAkaTileFromHand() && Tile.canBeAka(t)));
                    }
                    out.add("consumed", used);
                } else if (action.type() == Action.Type.PON) {
                    out.add("consumed", sameTiles(id, 2, action.usesAkaTileFromHand()));
                } else if (action.type() == Action.Type.DAIMINKAN) {
                    out.add("consumed", sameTiles(id, 3, Tile.canBeAka(id) && !source.isAkaTile()));
                }
            }
            case ANKAN -> out.add("consumed", sameTiles(id, 4, Tile.canBeAka(id)));
            case KAKAN -> {
                boolean red = request.observation().hand(request.seat()).hasAkaTile(id);
                out.addProperty("pai", tile(id, red));
                out.add("consumed", sameTiles(id, 3, Tile.canBeAka(id) && !red));
            }
            default -> { /* Pass and abortive draw carry no tile. */ }
        }
        return out;
    }
}
