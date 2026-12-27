# 八上历史手账（iOS 打包说明）

本目录同时支持 **3 种打开方式**，进度与错题记录全部保存在设备本地：

1. **电脑直接用**：双击 `index.html`。
2. **iOS / iPadOS 免签名离线 App（最省心，永不过期）**：把仓库推到 GitHub 后，打开 Settings → Pages 选择 `main` 分支部署 → 在 iPhone/iPad 的 Safari 打开网址 → 点底部分享按钮 → **「添加到主屏幕」**，即可全屏离线使用（已配 `manifest.json`、`sw.js` 与 `史` 印章图标）。
3. **iOS 原生套壳 `.ipa`（GitHub Actions 自动构建）**：
   - 推送本仓库到 GitHub 的 `main`（或 `master`）分支；
   - 打开仓库 **Actions** 页面，等待 `Build Unsigned iOS IPA` 跑完（约 3–5 分钟）；
   - 在底部 **Artifacts** 下载 `Lishi8A-unsigned-ipa`，解压得到 `Lishi8A-unsigned.ipa`。

## 如何安装未签名 `.ipa`
- **TrollStore（巨魔）**：直接打开安装，永久有效。
- **SideStore / AltStore / Sideloadly**：用自己的 Apple ID 免费自签安装（免费账号每 7 天续签一次，SideStore 可在手机端无线续签）。
- **个人开发者证书（$99/年）或第三方签发工具**：用你的证书签名安装。

> 提示：免费 GitHub 账号使用 `macos-latest` 公开仓库**不限时免费**，私有仓库会消耗每月 Actions 分钟数（macOS 倍率为 10×），如果不想扣额度可以把本仓库设为 Public。
