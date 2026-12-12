// SPDX-License-Identifier: GPL-3.0-only
package com.epsilon.prism.model;

import ai.djl.ndarray.NDArray;
import ai.djl.ndarray.NDArrays;
import ai.djl.ndarray.NDManager;
import ai.djl.ndarray.types.DataType;

/**
 * Epsilon's v760 Windows JAR implements packed attention on CPU, but its native
 * GPU kernel requires ROCm. Use the same relation table with ordinary DJL
 * tensor operations on CUDA. No change to the token schema or model weights.
 */
final class PortableAttention {
    private PortableAttention() {}

    private static boolean useNative(NDArray queries) {
        return !queries.getDevice().isGpu() && !Boolean.getBoolean("prism.testPortableAttention");
    }

    static NDArray packedRelationScaledDotProductAttention(
            NDArray query, NDArray keyValue, NDArray mask, NDArray codes,
            NDArray table, int heads, int entries, double scale) {
        if (useNative(query)) {
            return NDArrays.packedRelationScaledDotProductAttention(
                    query, keyValue, mask, codes, table, heads, entries, scale);
        }
        long rows = query.getShape().get(0);
        long numQueries = query.getShape().get(1);
        long tokens = keyValue.getShape().get(1);
        long width = query.getShape().get(2);
        long dim = width / heads;
        NDManager owner = query.getManager();
        try (NDManager scratch = owner.newSubManager()) {
            query.tempAttach(scratch);
            keyValue.tempAttach(scratch);
            mask.tempAttach(scratch);
            codes.tempAttach(scratch);
            table.tempAttach(scratch);
            NDArray q = query.toType(DataType.FLOAT32, false)
                    .reshape(rows, numQueries, heads, dim).transpose(0, 2, 1, 3);
            NDArray kv = keyValue.toType(DataType.FLOAT32, false)
                    .reshape(rows, tokens, 2, heads, dim);
            NDArray k = kv.get(":, :, 0, :, :").transpose(0, 2, 3, 1);
            NDArray v = kv.get(":, :, 1, :, :").transpose(0, 2, 1, 3);
            NDArray logits = q.matMul(k).mul(scale);

            // Seven 4-bit relation IDs in two signed 16-bit words. The static
            // offset preserves every nibble and avoids signed remainder issues.
            // Only the bias columns are learned; the relative values are zero.
            NDArray bias = table.get(":, 0:{}", heads);
            NDArray words = codes.toType(DataType.FLOAT32, false).add(65536);
            for (int s = 0; s < RelationClass.SEGMENTS; s++) {
                NDArray ids = words.get(":, :, :, {}", s / 4)
                        .div(1 << (4 * (s % 4))).floor().mod(entries)
                        .add(s * entries).toType(DataType.INT32, false).reshape(-1);
                try (NDArray values = NDArrays.gatherRows(bias, ids)) {
                    logits.addi(values.reshape(rows, numQueries, tokens, heads).transpose(0, 3, 1, 2));
                }
            }
            logits.addi(mask.sub(1).mul(1e9f).reshape(rows, 1, 1, tokens));
            NDArray out = logits.softmax(3).matMul(v).transpose(0, 2, 1, 3)
                    .reshape(rows, numQueries, width).toType(query.getDataType(), false);
            out.attach(owner);
            return out;
        }
    }
}
