# Source and licenses / 来源与许可 / 原作とライセンス

Konten Dojo Prism is an independent, unofficial adaptation of **魂天道场**. The version number 4.1.0 refers to this project. The model identifier v760 comes from Epsilon.

| Component | Source and terms |
| --- | --- |
| Original application, artwork, replay tools and userscript | [iqichen/konten-dojo v3.9.1, commit 7436798](https://github.com/iqichen/konten-dojo/tree/74367980f8fad35ee2869bb072bee339e59314b9). Copyright © 2026 iqichen. The original [MIT notice](LICENSE) is retained. The changes to the Python application, web UI and documentation in this edition are also offered under MIT. |
| Java inference bridge, adaptations and Java parity test | [KoutaChan/Epsilon, tag epsilon-prism-v760, commit 6a3698f](https://github.com/KoutaChan/Epsilon/tree/6a3698f779072b7ee945fc19b1e21531db5517df). The Java files in `prism/` and `tests/PrismBridgeTest.java` are distributed under [GNU GPL v3.0](prism/LICENSE). |
| Epsilon-Prism v760 model | Copyright © 2026 KoutaChan. The [weights license](docs/WEIGHTS-LICENSE) covers `policy.json`, `m0/model.json` and `m0/weights.bin`. The installer retrieves the weights and runtime from the [official release](https://github.com/KoutaChan/Epsilon/releases/tag/epsilon-prism-v760). They are separate downloads. |

## Changes in this edition

The original game UI and replay library now use a Python adapter that sends each seat’s visible MJAI history to a local Java process. The adapter filters legal moves, pairs riichi with the intended discard, and batches replay decisions. Existing archive keys and the userscript namespace are retained for compatibility. The original Mortal-S42 checkpoint and network are no longer used.

The Java changes dated 2026-12-12 adapt [EncoderLayer](prism/EncoderLayer.java) and [FrozenNetwork](prism/FrozenNetwork.java) from [the upstream model package](https://github.com/KoutaChan/Epsilon/tree/6a3698f779072b7ee945fc19b1e21531db5517df/epsilon-prism/src/main/java/com/epsilon/prism/model). [PortableAttention](prism/PortableAttention.java) provides a DJL implementation for CUDA. The bridge uses FP32 and keeps the official CPU path as a reference. [PrismBridge](prism/PrismBridge.java) is the JSON Lines entry point. [Setup](setup_prism.py) compiles the local sources against the unmodified JAR and puts the compiled classes first on the classpath.

## Replay sources in 4.1.0

The optional link importer uses the [public Paipu Studio desktop service](https://ninklang.tech/) described by [ninkjin’s analyzer](https://github.com/ninkjin/Majsoul-Mortal-Analyzer). Use one authorized replay at a time and follow the [service terms](https://ninklang.tech/terms) and [privacy notice](https://ninklang.tech/privacy).

The report importer reads game records from [mjai-reviewer](https://github.com/Equim-chan/mjai-reviewer) and [KillerDucky](https://github.com/killerducky/killer_mortal_gui) reports. The [public conversion fixtures](https://github.com/Equim-chan/mjai-reviewer/tree/master/convlog/tests/testdata) helped verify Tenhou 6 compatibility. No third-party scores, report pages or external test games are bundled.

## Other dependencies

The application uses [Akagi’s libriichi Python binding](https://github.com/shinkuan/Akagi/releases/tag/v0.1.1-libriichi) for game state and legal actions, [RiichiEnv](https://pypi.org/project/riichienv/) for simulation, and the dependencies in [requirements.txt](requirements.txt). External libraries, the optional PyTorch installation and [Eclipse Temurin](https://adoptium.net/) remain subject to their own licenses. No player records, installed runtimes or model binaries are included in the source distribution.
