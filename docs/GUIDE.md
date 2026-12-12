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

## 雀魂取谱（v4.1.0）

1. 在「牌谱」粘贴整段分享文字，如 `雀魂牌谱:https\://game.maj-soul.com/1/?paipu=…`。无需手动去掉前缀或反斜杠。保留末尾的玩家标识有助于定位座位。
2. 在「雀魂取谱」选择一种方式，点击「复盘」。道场先用对局 UUID 查找本机存档，已有牌谱和旧分数继续保留。
3. 在「详情」核对座位和局数，再开始练习。

**免登录 · 牌谱工房**　只适用于标准四麻东风战和半庄。若本机没有这份牌谱，选择此方式并点击「复盘」后，道场会将整理后的链接发给 [ninklang.tech](https://ninklang.tech/) 的匿名桌面接口。该服务用自己的账号获取并转换牌谱，无需你的雀魂账号或密码。Prism 在本机评分。只提交有权查看的单场牌谱，遇到 `540` 请暂停请求，稍后再试或切换到网页回放。

按[隐私说明](https://ninklang.tech/privacy)，新转换结果默认最多保留 7 天，请求记录与令牌最多 24 小时，部分失败排查数据可能加密保留 30 天。使用前可查看[服务状态](https://ninklang.tech/status)和[使用条款](https://ninklang.tech/terms)。

**网页回放**　需要完整牌山或不希望向牌谱工房发送链接时，安装 [Tampermonkey](https://www.tampermonkey.net/) 并[允许用户脚本运行](https://www.tampermonkey.net/faq.php?locale=zh&q=Q209)。道场启动后，在同一浏览器打开[本机复盘脚本](http://127.0.0.1:8765/konten-dojo.user.js)，安装或更新，登录雀魂网页版并刷新。确认右上角出现「王」字图标后即可使用。

## 已有检讨报告或文件

- 已在 [mjai.ekyu.moe](https://mjai.ekyu.moe/zh-cn.html) 完成检讨时，复制 KillerDucky 结果页链接，粘贴到「牌谱」同一输入框并点击「复盘」。道场直接从该站读取已有报告，无需再向牌谱工房提交。
- 已保存报告 JSON、经典版完整 HTML 或天凤 6 JSON 时，点「导入」选择文件。文件只在本机读取，不会上传。
- 请选择未筛选的整场报告，核对座位和局数。转换文件若缺少完整牌山，只能还原已记录的摸牌，无法确定尚未摸出的牌序。

### 给报告关联原链接

部分检讨报告没有对局编号。请先核对对局和座位，在上方输入框粘贴该局的雀魂分享链接，再点该报告「详情」里的「关联链接」。此操作只更新本机索引，保留已保存的牌谱和评分。以后粘贴同一雀魂链接并点「复盘」时会直接打开存档。若选错了对局，可用「更改关联」修改。

## 保留旧牌谱

- 迁移到新目录前，先关闭道场，备份原目录的 `replays`。新目录没有牌谱时可复制整个文件夹，包括 `index.json`。两边已有牌谱时请勿直接覆盖索引。
- 在「牌谱 → 详情」选择「用 Prism 重新评分」，即可更新单场结果和错题。重评会替换这一场原有的评分，保留牌谱原文。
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
