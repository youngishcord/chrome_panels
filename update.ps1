<#
.SYNOPSIS
    Обновить расширение до последнего тега релиза GitHub (git checkout).

.DESCRIPTION
    Скрипт лежит в корне репозитория расширения (он же — папка, из которой
    Chrome загружает его как unpacked). Действия:
      1. Спрашивает GitHub Releases API, какой тег последний (vX.Y.Z).
      2. Сравнивает с версией manifest.json.
      3. Если тег новее: git fetch --tags + git checkout <тег>.
      4. Напоминает перезагрузить расширение на chrome://extensions.

    Код автоматической установки внутри расширения (js/updater.js) убран из
    репозитория и живёт в ветке «auto-updater»: Windows Defender детектит его
    как Trojan:Win32/Fauppod.A!cl. В main его нет — Defender ругаться не будет.

.EXAMPLE
    .\update.ps1
    .\update.ps1 -Repo 'youngishcord/chrome_panels'
#>
param(
    [string]$Repo = 'youngishcord/chrome_panels',
    [string]$Branch = 'main'   # ветка, к которой возвращаться после проверки
)

$ErrorActionPreference = 'Stop'
$repoRoot = $PSScriptRoot

function Get-CurrentVersion {
    $mf = Get-Content (Join-Path $repoRoot 'manifest.json') -Raw | ConvertFrom-Json
    return $mf.version
}

function Compare-Version([string]$a, [string]$b) {
    # true, если $a строго новее $b (числовое сравнение по частям)
    $pa = $a.Split('.') | ForEach-Object { [int]$_ }
    $pb = $b.Split('.') | ForEach-Object { [int]$_ }
    for ($i = 0; $i -lt [Math]::Max($pa.Count, $pb.Count); $i++) {
        $x = if ($i -lt $pa.Count) { $pa[$i] } else { 0 }
        $y = if ($i -lt $pb.Count) { $pb[$i] } else { 0 }
        if ($x -ne $y) { return $x -gt $y }
    }
    return $false
}

Write-Host '==> Спрашиваю GitHub о последнем релизе…'
try {
    $release = Invoke-RestMethod -Headers @{ 'User-Agent' = 'start-menu-updater' } `
        "https://api.github.com/repos/$Repo/releases/latest"
} catch {
    Write-Error "GitHub недоступен: $($_.Exception.Message)"
    exit 1
}

$tag = $release.tag_name
if ($tag -notmatch '^v\d+(\.\d+)*$') {
    Write-Error "Последний тег '$tag' не похож на версию vX.Y.Z — обновите вручную"
    exit 1
}
$latest = $tag.Substring(1)
$current = Get-CurrentVersion

Write-Host "    Установлена: $current, последний релиз: $latest"

if (-not (Compare-Version $latest $current)) {
    Write-Host '==> Уже стоит последняя версия — ничего не делаю.'
    exit 0
}

# незакоммиченные изменения помешают checkout — не трогаем их молча
$dirty = git -C $repoRoot status --porcelain
if ($dirty) {
    Write-Error @"
В репозитории есть незакоммиченные изменения — checkout тега их затёр бы.
Сначала закоммитьте или уберите (git stash), потом запустите снова:
$dirty
"@
    exit 1
}

Write-Host "==> Перехожу на тег $tag…"
git -C $repoRoot fetch --tags --prune origin
git -C $repoRoot checkout --quiet $tag

Write-Host @"
==> Расширение обновлено до $latest (checkout $tag, detached HEAD).

Дальше вручную:
  1. chrome://extensions → «Обновить»/reload у Start Menu.
  2. Вернуться к разработке:  git checkout $Branch
"@