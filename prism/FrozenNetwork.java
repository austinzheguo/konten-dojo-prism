// SPDX-License-Identifier: GPL-3.0-only
// Derived from KoutaChan/Epsilon (epsilon-prism-v760), epsilon-prism/src/main/java/
// com/epsilon/prism/model/FrozenNetwork.java, commit 6a3698f779072b7ee945fc19b1e21531db5517df.
// 2026-12-12: match the reference CPU precision on CUDA; omit training-only hooks.
package com.epsilon.prism.model;

import ai.djl.Device;
import ai.djl.engine.InferenceMode;
import ai.djl.ndarray.NDArray;
import ai.djl.ndarray.NDManager;
import ai.djl.pytorch.engine.PtEngine;
import ai.djl.training.ParameterStore;
import com.epsilon.network.NetworkRuntime;
import java.io.IOException;
import java.nio.file.Path;

/** Inference only. Avoid BF16 rounding at small utility gaps in the reviewer. */
public final class FrozenNetwork implements AutoCloseable {
    private final NDManager manager;
    private final PrismNetwork network;

    private FrozenNetwork(NDManager manager, PrismNetwork network) {
        this.manager = manager;
        this.network = network;
    }

    public static FrozenNetwork load(Path model, Device device) throws IOException {
        NetworkRuntime.initialize();
        NDManager manager = NDManager.newBaseManager(device, PtEngine.ENGINE_NAME);
        try {
            return new FrozenNetwork(manager, PrismNetwork.load(model, manager));
        } catch (IOException | RuntimeException | Error failure) {
            manager.close();
            throw failure;
        }
    }

    public Device device() { return manager.getDevice(); }
    public PrismShape shape() { return network.shape(); }
    public NDManager newScope() { return manager.newSubManager(); }
    public Uploads newUploads() { return Uploads.on(manager); }
    public InferenceMode inference() { return manager.getEngine().newInferenceMode(); }

    public NDArray scores(NetworkInputs inputs) {
        return network.forward(new ParameterStore(manager, false), inputs,
                Pass.inference(Precision.FLOAT32, null)).scores();
    }

    @Override
    public void close() { manager.close(); }
}
