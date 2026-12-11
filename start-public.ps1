# 一键开张：启动纸条服务器 + 公网通道（免注册），断线自动重连
# 用法：右键「使用 PowerShell 运行」，或在 PowerShell 里执行  E:\AI\paper-note\start-public.ps1
# 窗口里会大字显示公网地址，发给同学即可。关掉这个窗口 = 网站下线。
Set-Location $PSScriptRoot
node public.js