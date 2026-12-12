# 魂天道场 · Prism 安装与排错

[简体中文](../README.md) · [English](../README_EN.md) · [日本語](../README_JA.md)

## 第一次安装

准备 Windows x64 和 64 位 CPython 3.12。下载[源码压缩包](https://github.com/austinzheguo/konten-dojo-prism/archive/refs/heads/main.zip)，解压后进入能看到 `server.py` 的文件夹。双击 `install_prism.bat`。完成后双击 `启动魂天道场.bat`，等待浏览器自动打开。首次下载运行库可能需要几分钟，请保留启动窗口。

使用 Git 克隆的版本只在干净的主分支上检查本仓库的更新。若提示安装依赖变动，关闭道场，执行 `git pull --ff-only` 后再运行 `install_prism.bat`。ZIP 安装不会自动拉取更新。

## 检查运行设备

应用启动后，在 PowerShell 执行以下命令。

```powershell
Invoke-RestMethod http://127.0.0.1:8765/api/state | Select-Object model_tag, model_device
```

`model_tag` 应显示 `Epsilon-Prism v760`。`model_device` 的 `gpu:0` 表示第一张显卡，`cpu` 表示处理器。若要临时指定设备，关闭道场后，在项目目录的同一 PowerShell 窗口运行下面的命令。使用 NVIDIA 时把 `cpu` 换成 `gpu:0`。

```powershell
$env:PRISM_DEVICE = "cpu"
.\启动魂天道场.bat
```

## 旧牌谱与雀魂脚本

- 迁移到新目录前，先关闭道场，备份原目录的 `replays`。新目录没有牌谱时可复制整个文件夹，包括 `index.json`。两边已有牌谱时请勿直接覆盖索引。
- 保留原目录升级时，旧分数会继续显示。在「牌谱 → 详情」选择「用 Prism 重新评分」，即可更新单场结果和错题。重评会替换这一场原有的评分，保留牌谱原文。
- 雀魂导入依赖已登录的网页。启动道场后，在同一浏览器打开[本机脚本](http://127.0.0.1:8765/konten-dojo.user.js)，安装或更新，再刷新雀魂。确认出现「王」字图标。分享文本请只粘贴从 `https://` 开始的地址。
- 本地服务只监听 `127.0.0.1:8765`。请勿将端口转发到公网。只导入来源可信的文件。

## 常见问题

| 现象 | 处理方法 |
| --- | --- |
| 找不到 Python 3.12 | 运行 `py -3.12 -V`。确认是 64 位 CPython 3.12，其他 Python 版本无法使用固定的牌局状态扩展。 |
| JDK 或模型校验失败 | 检查 GitHub 下载是否可用后重跑 `install_prism.bat`。已有 JDK 时，可将 `PRISM_JAVA_HOME` 指向同时包含 `bin\java.exe` 和 `bin\javac.exe` 的 JDK 21 或更高版本目录。 |
| 启动后没有页面 | 先看窗口是否已显示「就绪」。如已就绪，手动打开 [127.0.0.1:8765](http://127.0.0.1:8765/)。如端口已占用，检查是否已有一个道场窗口。 |
| GPU 初始化失败 | 先用 `cpu` 确认基础安装，再按[主页说明](../README.md)检查驱动及当前虚拟环境的 CUDA 版 PyTorch。 |
| 页面仍显示旧版 | 在道场按 Ctrl+F5 强制刷新。雀魂侧需单独更新复盘脚本并刷新游戏页面。 |

## 验证推理

在项目目录运行。前两条适用于 CPU，最后一条仅用于已启用 CUDA 的环境。

```powershell
.\.venv\Scripts\python.exe -m unittest discover -s tests
.\.venv\Scripts\python.exe verify_prism.py
.\.venv\Scripts\python.exe verify_prism.py --gpu
```

[Python 测试](../tests/test_prism.py)覆盖可见信息、合法动作与立直组合等逻辑。[Java 测试](../tests/PrismBridgeTest.java)以官方 JAR 的 CPU 推理为基准，检查固定局面的合法候选和原始分数，要求逐项绝对误差小于 `0.00001`。这个测试衡量实现的一致性，无法据此判断模型之间的对局强弱。
