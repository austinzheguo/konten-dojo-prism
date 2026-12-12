[简体中文](README.md) · [English](README_EN.md) · [日本語](README_JA.md)

# <img src="docs/logo.svg" width="34" alt=""> 魂天道场 · Prism

**把一局雀魂或天凤牌谱，变成能重打的四人立直麻将练习题。** 先找出分歧最大的一巡，再试试另一张牌、另一种立直时机，看看之后几巡会发生什么。

这是基于 [iqichen 的魂天道场 v3.9.1](https://github.com/iqichen/konten-dojo/tree/74367980f8fad35ee2869bb072bee339e59314b9) 开发的**非官方改进版**。保留原作的何切、全局对战和牌谱库，将出题、对手决策、提示与四家复盘统一接入 [KoutaChan 的 Epsilon-Prism v760](https://github.com/KoutaChan/Epsilon/releases/tag/epsilon-prism-v760)。模型在本机运行，支持 CPU 和 NVIDIA GPU。

[下载源码 ZIP](https://github.com/austinzheguo/konten-dojo-prism/archive/refs/heads/main.zip) · [安装与排错](docs/GUIDE.md) · [改动与署名](NOTICE.md)

## 从一手犹豫过的牌开始

假设南四局你选择了立直，复盘时想看看默听是否更好。

| 在哪里 | 可以做什么 |
| --- | --- |
| **牌谱** | 选中那场对局，打开「详情」，切换到自己的座位。按巡查看实战选择与 Prism 推荐的差距。 |
| **何切** | 把这一巡单独拿出来重做。比较立直和默听的候选手、有效牌，以及多次模拟得到的和率、铳率和局收支。 |
| **全局** | 点「接管」从该巡继续打。选「原牌山」复现后续摸牌，或选「新牌山」打乱未知牌，减少记住牌山带来的影响。也可以新开东风战或半庄。 |

### Prism 版的改动

- **按座位评估。** 推理时隐藏其他三家的手牌、摸牌和未来牌山。立直与对应的弃牌合并评估，赤五和普通五分别处理。
- **旧牌谱按需重评。** 「牌谱 → 详情 → 用 Prism 重新评分」可更新单场四家评价和错题。未重评的旧记录保留原分，已用 v760 评分的对局不显示该按钮。
- **本地批量推理。** 同一局的多个决策点可批量提交给常驻 Java 进程。提供 CPU 与 CUDA 的[一致性测试](docs/GUIDE.md#验证推理)，可对照官方 JAR 检查每个候选动作的原始评分。

## Windows 安装

需要 **Windows x64 和 64 位 CPython 3.12**。安装与首次启动需要联网。应用界面为简体中文。

1. [下载 ZIP](https://github.com/austinzheguo/konten-dojo-prism/archive/refs/heads/main.zip) 并解压到可写目录。
2. 双击 `install_prism.bat`，等待安装完成。
3. 双击 `启动魂天道场.bat`，浏览器会打开 [本机道场](http://127.0.0.1:8765/)。使用期间保持启动窗口打开。下次只需做这一步。

也可以在 PowerShell 中安装并启动。

```powershell
git clone https://github.com/austinzheguo/konten-dojo-prism.git
cd konten-dojo-prism
py -3.12 setup_prism.py
.\启动魂天道场.bat
```

[安装脚本](setup_prism.py) 会创建虚拟环境、校验官方模型与 JAR 的 SHA-256，并编译 Java 桥接程序。找不到可用的 JDK 21 或更高版本时，会在项目内安装 JDK。首次运行还会下载推理运行库。

**可选的 NVIDIA 加速**　如显卡和驱动支持 CUDA 12.8，关闭道场后在项目目录运行以下命令，再重新启动。

```powershell
.\.venv\Scripts\python.exe -m pip install torch==2.11.0 --index-url https://download.pytorch.org/whl/cu128
```

默认自动选择设备。启动窗口中的 `gpu:0` 表示使用第一张显卡，`cpu` 表示使用处理器。

## 导入已结束的牌谱

### 雀魂分享链接（v4.1.0）

1. 打开「牌谱」，粘贴完整分享文字。保留 `雀魂牌谱:` 前缀、`https\://` 中的反斜杠和链接末尾的玩家标识即可。
2. 在「雀魂取谱」选择下表中的方式，点击「复盘」。道场先按对局 UUID 查找本地存档，已有记录和旧评分会保留。
3. 打开「详情」，确认选择的是自己的座位。

| 取谱方式 | 何时使用 |
| --- | --- |
| **免登录 · 牌谱工房** | 无需登录雀魂或安装脚本。选择此项并点击「复盘」时，尚未入库的分享链接会经整理后提交给第三方 [牌谱工房](https://ninklang.tech/) 的匿名桌面接口。仅支持标准四麻东风战和半庄。 |
| **网页回放** | 希望保留完整牌山，或不想把链接交给牌谱工房时使用。安装 [Tampermonkey](https://www.tampermonkey.net/) 和[本机复盘脚本](http://127.0.0.1:8765/konten-dojo.user.js)，登录雀魂网页版并刷新，确认出现「王」字图标。 |

请只提交有权查看的牌谱。遇到 `540` 请勿连续重试，可改用网页回放。查看牌谱工房的[服务状态](https://ninklang.tech/status)、[隐私说明](https://ninklang.tech/privacy)和[使用条款](https://ninklang.tech/terms)。

### 已有检讨报告或天凤牌谱

- 在同一输入框粘贴 [mjai.ekyu.moe](https://mjai.ekyu.moe/zh-cn.html) 已生成的 KillerDucky **结果页链接**，点击「复盘」。道场只从该站读取已有报告。天凤牌谱可直接粘贴 URL 或日志 ID。
- 点击「导入」可在本机读取报告 JSON、经典版完整 HTML 或天凤 6 JSON，文件不会上传。请使用包含所有局的未筛选报告，并核对座位。转换后的牌谱可能缺少完整牌山，此时只能还原已记录的摸牌。

Prism 在本机评分。牌谱及索引保存在 `replays/`，默认由 Git 忽略。分享导出的文件前请检查账号信息和对局标识。

## 怎样读分数

界面里的「差」等于第一候选与该动作的原始评分差乘以 200。原始差为 0.003 时，界面显示 0.60。越小表示两种选择越接近。

| 显示差值 | 道场判定 |
| --- | --- |
| ≤ 0.40 | 妙手 |
| > 0.40 且 < 1.00 | 本手 |
| ≥ 1.00 | 恶手 |

这套阈值用于安排练习。和率与局收支来自后续模拟，不能直接从分差换算。不同引擎的历史总分也不宜直接比较。v760 面向天凤四麻半庄，复盘东风战或其他计分规则时，请结合场况和顺位条件判断。

## 致谢与许可

感谢 [iqichen / konten-dojo](https://github.com/iqichen/konten-dojo) 提供的道场、界面和牌谱工具，以及 [KoutaChan / Epsilon](https://github.com/KoutaChan/Epsilon/tree/epsilon-prism-v760) 提供的模型和推理实现。道场原作使用 [MIT 许可](LICENSE)，Java 桥接及 Epsilon 派生代码使用 [GPL v3](prism/LICENSE)，v760 权重单独采用 [MIT 许可](docs/WEIGHTS-LICENSE)。详见[来源与改动](NOTICE.md)。

仅用于个人练习与赛后复盘。请勿用于线上实战辅助、自动对局、比赛作弊或赌博。
