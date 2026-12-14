<#
.SYNOPSIS
    Один раз регистрирует обработчик протокола startmenu-update:// в HKCU
    (без прав администратора). Кнопка «Обновить» в расширении открывает
    startmenu-update://update — Windows запускает update.ps1 из этого
    репозитория (git fetch --tags + git checkout тега последнего релиза).

.EXAMPLE
    .\install-update-handler.ps1            # установить обработчик
    .\install-update-handler.ps1 -Uninstall # убрать обработчик
#>
param(
    [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'
$protocol = 'startmenu-update'
$regPath = "HKCU:\Software\Classes\$protocol"
$target = Join-Path $PSScriptRoot 'update.ps1'

if (-not (Test-Path $target)) {
    Write-Error "update.ps1 не найден рядом со скриптом установки: $target"
    exit 1
}

if ($Uninstall) {
    if (Test-Path $regPath) {
        Remove-Item $regPath -Recurse -Force
        Write-Host "==> Обработчик ${protocol}:// удалён."
    } else {
        Write-Host "==> Обработчик и так не установлен."
    }
    exit 0
}

# Команда запуска: новое окно PowerShell с прогрессом обновления.
# %1 не передаём — update.ps1 сам спрашивает GitHub о последнем теге.
$command = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Normal -File `"$target`""

New-Item -Path "$regPath\shell\open\command" -Force | Out-Null
Set-ItemProperty -Path $regPath -Name '(default)' -Value "URL:startmenu-update"
Set-ItemProperty -Path "$regPath\shell\open\command" -Name '(default)' -Value $command

Write-Host @"
==> Обработчик ${protocol}:// зарегистрирован (HKCU, без админ-прав).
    Команда: $command

Теперь в расширении: Настройки → «О расширении» → кнопка обновления
откроет окно скрипта, который перейдёт на тег последнего релиза.
После этого: chrome://extensions → reload у Start Menu.

Удалить: .\install-update-handler.ps1 -Uninstall
"@