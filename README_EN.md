[简体中文](README.md) · [English](README_EN.md) · [日本語](README_JA.md)

# <img src="docs/logo.svg" width="34" alt=""> Konten Dojo Prism

**Turn a completed Mahjong Soul or Tenhou game into a riichi mahjong drill.** Find a turn you were unsure about, try a different discard, then play out the hand from that position.

This is an **unofficial adaptation of [iqichen’s Konten Dojo v3.9.1](https://github.com/iqichen/konten-dojo/tree/74367980f8fad35ee2869bb072bee339e59314b9)** for four-player riichi. It uses [Epsilon-Prism v760 by KoutaChan](https://github.com/KoutaChan/Epsilon/releases/tag/epsilon-prism-v760) for puzzle choices, bot decisions, hints and reviews of all four seats. Inference runs locally on a CPU or NVIDIA GPU.

[Download ZIP](https://github.com/austinzheguo/konten-dojo-prism/archive/refs/heads/main.zip) · [Source and licenses](NOTICE.md) · [Original project](https://github.com/iqichen/konten-dojo)

> The app interface is in Simplified Chinese. The labels below match the buttons on screen.

## Revisit a decision

Suppose you declared riichi in the final hand and now wonder whether staying silent would have been better.

| Tab | What to try |
| --- | --- |
| 牌谱 · Replays | Open 详情 (details), select your seat and find the turn where you declared riichi. Compare your move with Prism’s first choice. |
| 何切 · Discard puzzles | Play the turn again. Compare the tiles that improve your hand and the simulated win rate, deal-in rate and average point gain for each choice. |
| 全局 · Play | Choose 接管 to take over. Keep the original wall with 原牌山, or shuffle the unseen tiles with 新牌山. You can also start a new East-only or South game. |

### What changed in Prism

- **Seat-specific decisions.** Each evaluation hides the other players’ hands and draws as well as the future wall. A riichi declaration and its discard are evaluated together. Red and regular fives remain distinct.
- **Selective rescoring.** Open 牌谱 → 详情 → 用 Prism 重新评分 to update all four seats and practice mistakes for a saved game. Existing ratings stay intact until you rescore. Games already scored with v760 have no rescore button.
- **Batched reviews.** A persistent Java process evaluates multiple decisions from each hand together. The included tests compare candidate actions and scores against the official CPU implementation.

## Windows setup

You need **64-bit Windows and 64-bit CPython 3.12**. Setup and the first launch require an internet connection.

1. [Download the ZIP](https://github.com/austinzheguo/konten-dojo-prism/archive/refs/heads/main.zip) and extract it to a writable folder.
2. Double-click `install_prism.bat` and let setup finish.
3. Double-click `启动魂天道场.bat`. The launcher opens [the local app](http://127.0.0.1:8765/). Leave its console open while you play. Repeat this step for subsequent sessions.

You can also use PowerShell.

```powershell
git clone https://github.com/austinzheguo/konten-dojo-prism.git
cd konten-dojo-prism
py -3.12 setup_prism.py
.\启动魂天道场.bat
```

[Setup](setup_prism.py) creates a virtual environment, verifies the SHA-256 hashes of the official JAR and weights, and compiles the Java bridge. It installs a local JDK if it cannot find JDK 21 or later. The inference engine may download native libraries on first use.

### Optional NVIDIA acceleration

If your NVIDIA GPU and driver support CUDA 12.8, close the app, run the following in the project folder and relaunch.

```powershell
.\.venv\Scripts\python.exe -m pip install torch==2.11.0 --index-url https://download.pytorch.org/whl/cu128
```

Device selection is automatic. Check the console for `gpu:0` or `cpu`. To force CPU mode, run `$env:PRISM_DEVICE = "cpu"` before launching from the same PowerShell window. Use `"gpu:0"` to request the first GPU.

## Import a completed game

### Mahjong Soul share links (v4.1.0)

1. Open **牌谱** (Replays) and paste the full share message. You can keep the `雀魂牌谱:` prefix, the backslash in `https\://` and the player suffix.
2. Choose a source under **雀魂取谱** and click **复盘** (Review). The dojo checks the game UUID against your local library first and preserves existing records and scores.
3. Open **详情** (Details) and check your seat.

| Source | When to use it |
| --- | --- |
| **免登录 · 牌谱工房** | No Mahjong Soul sign-in or userscript needed. When you select this and click 复盘 for a new game, the dojo sends the normalized link to the anonymous desktop API of [Paipu Studio](https://ninklang.tech/), a third party. Standard four-player East and South games only. |
| **网页回放** | Choose web replay for the full wall or to keep the link out of Paipu Studio. Install [Tampermonkey](https://www.tampermonkey.net/) and the [local review script](http://127.0.0.1:8765/konten-dojo.user.js), sign in to Mahjong Soul and reload. Look for the gold 王 tile. |

Only submit games you have permission to review. If you see `540`, avoid repeated requests and try web replay instead. See Paipu Studio’s [status](https://ninklang.tech/status), [privacy notice](https://ninklang.tech/privacy) and [terms](https://ninklang.tech/terms).

### Existing reports and Tenhou logs

- Paste a completed **KillerDucky result URL** from [mjai.ekyu.moe](https://mjai.ekyu.moe/) into the same field and click **复盘**. The dojo retrieves the existing report directly from that site. Tenhou URLs and log IDs also work.
- Use **导入** (Import) to open a saved report JSON, a complete classic HTML report or Tenhou 6 JSON locally. No file is uploaded. Use an unfiltered report with every hand and verify your seat. Converted logs may lack the full wall, in which case only recorded draws can be reconstructed.

Prism scores games locally. Git ignores the `replays/` folder. Check exported files for player and game identifiers before sharing them.

## Read the scores

The displayed gap is **200 times the difference between Prism’s top score and the candidate score**. A raw difference of 0.003 appears as 0.60. Smaller gaps mean the model considers the moves closer.

| Gap | Practice label |
| --- | --- |
| ≤ 0.40 | 妙手 · Excellent |
| > 0.40 and < 1.00 | 本手 · Reasonable |
| ≥ 1.00 | 恶手 · Review this move |

Win rates and point estimates come from simulated continuations. A score gap cannot be converted directly into a probability. Avoid comparing overall grades across engines. The model targets four-player Tenhou South games, so consider placement incentives when reviewing shorter games or different scoring rules.

## Check the installation

Run these commands from the project folder. The second command compares the bridge with the official v760 CPU implementation. Append `--gpu` to include CUDA.

```powershell
.\.venv\Scripts\python.exe -m unittest discover -s tests
.\.venv\Scripts\python.exe verify_prism.py
```

## Credits and licenses

Thanks to [iqichen](https://github.com/iqichen/konten-dojo) for the original dojo, interface and replay tools, and to [KoutaChan](https://github.com/KoutaChan/Epsilon/tree/epsilon-prism-v760) for Epsilon. The original dojo is [MIT-licensed](LICENSE). The Java bridge and Epsilon adaptations use [GPL v3](prism/LICENSE). The v760 model weights have a [separate MIT license](docs/WEIGHTS-LICENSE). See [NOTICE.md](NOTICE.md) for provenance and modifications.

For personal practice and post-game review only. Do not use this project for live assistance, automated online play, cheating or gambling.
