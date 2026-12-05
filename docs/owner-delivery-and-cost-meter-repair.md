# 主人私聊递送与计费结束修复

两个修复使用统一更新器，各自单独预检和安装。版本或程序 SHA 不匹配时停止，不改模型来源、QQ 路由、人格或原有回复分批规则。

```powershell
node scripts/update-aurabot-module.js --data-dir <Aurabot数据绝对路径> --native-host <Aurabot程序绝对路径> --repair-owner-delivery
node scripts/update-aurabot-module.js --data-dir <Aurabot数据绝对路径> --native-cost-meter <dsh-cost-meter绝对路径> --repair-cost-meter-finish
```

第一项针对当前已审核的 `dsh-aurabot-qq@1.3.0-beta.1`，只为主人私聊按真实消息 ID 和最终发送片段记流水、最后回复及情绪输入。纯排队显示 pending；部分送达显示 partial。补发真实回执以队列 ID 和消息 ID 幂等归档，延迟归档不重跑旧情绪判断。重启后发送结果未知的条目不会自动重发。其他私聊和群聊保持原行为。

第二项针对 `dsh-cost-meter@1.9.72`，安装已审核的计费结束和重叠读取修复。完整公开程序清单位于 `scripts/lib/cost-meter-public-program.json`，301 个程序、文档、语言和公开图片文件逐个匹配 SHA。未知文件或同名内容变化均拒绝归档。依赖、缓存、私人数据和账户凭据不上传。

实际安装加 `--apply --host-origin http://127.0.0.1:<端口>`，通过原生 `/aurabot/api/maintenance/host-status` 确认唯一启用的 Aurabot、已知所有权、空闲代理和空收件箱。更新器也可接收维护脚本传入的 `validateHost` 回调，安装前重复核查。

已获授权暂时停止 DSH 时，可用 `--stopped-host <DeepSeek Harness.exe绝对路径>` 替代 `--host-origin`。只在 apply 时使用；文件必须存在且为 `.exe`。通过 `Get-CimInstance Win32_Process` 以不区分大小写的完整 `ExecutablePath` 比较，安装前至少两次确认匹配进程为零。查询失败、程序重新启动或可执行文件变化均停止。路径通过子进程环境变量传递，不拼接到 PowerShell 代码。更新器本身不关闭或重启 DSH；临时停机及恢复由已授权的维护流程完成。

两项均先将完整旧公开程序交给现有 `updateWorkHours` 流程：上传 GitHub Releases，匿名公开下载，核对 ZIP 和恢复清单，解压到受管合成 scratch，再逐文件落盘核对 SHA。通过后重复验证宿主与整棵代码树，最后原子替换变化文件；失败回滚并保留恢复回执。代码恢复成功不代表运行时已经加载，也不代表历史聊天或数据库需要回退。

递送备份标签为 `aurabot-native-chat-code-backups`，计费备份为 `aurabot-cost-meter-code-backups`。实际安装返回 `release_url`、`zip_asset`、`tree_sha256` 和本地 `backup`。归档内 `host/` 对应相应插件程序根目录；恢复到新目录并核对依赖，勿覆盖私人账本、聊天或记忆库。重启或官方插件重载后，再检查运行时错误、递送版本 getter 和真实自然对话。合成测试不会调用模型或发送 QQ。

```powershell
node scripts/run-tests.js owner-delivery-patch.test.js cost-meter-finish-patch.test.js cost-meter-updater.test.js native-chat-updater.test.js work-hours-updater.test.js
```
