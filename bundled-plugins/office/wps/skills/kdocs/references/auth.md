# 认证详情与故障排除

> 何时打开：`auth_login.sh` 登录失败需手动获取 Token / 需要诊断认证状态 / 需要退出登录。日常使用无需阅读。

## 诊断与退出

| 操作 | 命令 |
|------|------|
| 查看状态 | `kdocs-cli auth status` |
| 退出登录（沙箱） | `kdocs-cli auth logout && rm -rf "${KDOCS_AUTH_ROOT:-/mnt/agents/.user/auth}/kdocs"`（清除密钥链 + 删除持久化目录，全沙箱生效；单独 `kdocs-cli auth logout` 只清当前沙箱，换沙箱会被 auth_restore.sh 恢复） |
| 退出登录（本地 macOS / Windows） | `kdocs-cli auth logout`（本地登录态仅存于密钥链，无持久化目录需清理） |

## 登录、持久化与跨沙箱迁移

| 操作 | 命令 | 说明 |
|------|------|------|
| 登录（沙箱，非阻塞两步） | ① `bash scripts/auth_login.sh` → ② 浏览器登录 → ③ `bash scripts/auth_login.sh poll` | start 生成链接写入状态文件后立即返回；poll 单次查询换取 token → 写密钥链 → 持久化 → 内置验证。全程无明文 token 输出；非沙箱环境拒绝执行 |
| 登录（本地 macOS / Windows） | `kdocs-cli auth login` | 仅写系统密钥链；本地无需持久化 |
| 恢复登录（仅沙箱） | `bash scripts/auth_restore.sh` | 密钥链未认证时，从持久化 token 文件恢复到密钥链；幂等，会话开始/换沙箱后首次使用前执行；非沙箱或从未登录时自动跳过 |

- 持久化路径：`${KDOCS_AUTH_ROOT:-/mnt/agents/.user/auth}/kdocs/token.enc`（加密存储，portal 按用户持久化，天然跨沙箱/跨会话迁移；`KDOCS_AUTH_ROOT` 环境变量可覆盖根目录）。最长保留 30 天，过期后 restore 自动删除文件并要求重新登录。加解密实现细节见脚本源码，无需在此关心
- 非阻塞要求：沙箱 shell 的输出在命令结束后才返回给模型，阻塞式轮询会导致登录链接无法展示给用户，因此登录拆为 start/poll 两步，禁止合并为阻塞循环。poll 退出码：0=完成，2=用户尚未完成登录（稍后重试），1=失败。状态文件 `/tmp/kdocs-auth-code` 仅存随机 code（非 token），换取成功后自动删除
- 环境门控：两个脚本仅供沙箱使用，以 `.user/auth/kdocs` 目录能否创建/是否存在判定（`KDOCS_AUTH_ROOT` 覆盖时以覆盖路径为准）；本地环境请使用 `kdocs-cli auth login`
- 安全约束：明文 token 只允许在「脚本内存 → kdocs-cli stdin → token 文件」之间流动，禁止打印到 stdout/stderr 或展示给用户；输出中只允许出现脱敏摘要
- token 过期后（API 返回 `400006`）：先 `bash scripts/auth_restore.sh`，仍失败则 `bash scripts/auth_login.sh` 重新登录；exchange 接口无 refresh 机制，无法自动续期

## 手动获取 Token（login 失败时的兜底方案）

当 `scripts/auth_login.sh` 因环境问题执行失败时，引导用户手动获取：

1. 用户在浏览器访问 https://www.kdocs.cn/latest（需已登录 WPS 账号）
2. 点击页面右上角个人头像旁的主菜单 → 选择「龙虾专属入口」→ 复制 Token
3. 用户将 Token 提供给 Agent
4. Agent 保存到密钥链：`kdocs-cli auth set-token "<TOKEN>"`

> 注意：`auth set-token` 只写密钥链，不会持久化到 `.user/auth/kdocs/token.enc`，该 token 无法跨沙箱迁移；下次成功执行 `scripts/auth_login.sh` 会自动补齐持久化文件。
