param([string]$Nome, [string]$Nova, [string]$Url)
$ErrorActionPreference = 'Stop'
$antiga = "$env:RUNNER_TEMP\antiga.exe"; $ProgressPreference = 'SilentlyContinue'
Invoke-WebRequest $Url -OutFile $antiga
$dir = "$env:LOCALAPPDATA\Programs\$Nome"

$script:rebentou = @{}; $script:falhou = $false
function Instalar($exe) {
  $t = [Diagnostics.Stopwatch]::StartNew()
  # Como a própria app faz ao atualizar-se: janela com a barra, sem perguntas.
  $p = Start-Process $exe -ArgumentList '/currentuser', '--updated' -PassThru
  if (-not $p.WaitForExit(240000)) { $p.Kill(); throw "O instalador ficou parado: $exe" }
  $t.Stop()
  if ($p.ExitCode -ne 0) {
    # Rebentou: qual foi o módulo e em que ponto ficou a instalação?
    Start-Sleep 4
    Write-Host "  !! $(Split-Path $exe -Leaf) saiu com $($p.ExitCode); ficheiros: $((Get-ChildItem $dir -Recurse -File -ErrorAction SilentlyContinue).Count); app: $(Test-Path "$dir\$Nome.exe"); registada: $(@(Get-ChildItem HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall -ErrorAction SilentlyContinue).Count)"
    Get-WinEvent -FilterHashtable @{ LogName = 'Application'; ProviderName = 'Application Error' } -MaxEvents 1 -ErrorAction SilentlyContinue | ForEach-Object { Write-Host $_.Message }
    $script:rebentou[(Split-Path $exe -Leaf)] += 1
    if ($exe -eq $Nova -and $script:rebentou[(Split-Path $exe -Leaf)] -gt 0) { $script:falhou = $true }
    return 999
  }
  Write-Host "  $([math]::Round($t.Elapsed.TotalSeconds, 1)) s  $(Split-Path $exe -Leaf)"
  if (-not (Test-Path "$dir\$Nome.exe")) { throw "Sem $Nome.exe depois de instalar" }
  [math]::Round($t.Elapsed.TotalSeconds, 1)
}
function Desinstalar {
  $u = Get-ChildItem "$dir\Uninstall*.exe" -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($u) { Start-Process $u.FullName -ArgumentList '/S', '/currentuser', "_?=$dir" -Wait }
  Remove-Item $dir -Recurse -Force -ErrorAction SilentlyContinue
}
function Mediana($v) { ($v | Sort-Object)[[int][math]::Floor($v.Count / 2)] }

$r = @{ antiga = @(); nova = @() }
foreach ($i in 1..8) { foreach ($v in 'antiga', 'nova') { Desinstalar; $r[$v] += Instalar $(if ($v -eq 'nova') { $Nova } else { $antiga }) } }
# Atualizar: publicada → nova, e nova → nova.
Desinstalar; Instalar $antiga | Out-Null; $atualizar = Instalar $Nova; $seguinte = Instalar $Nova
$fic = (Get-ChildItem $dir -Recurse -File | Measure-Object Length -Sum)
$txt = @"
### $Nome
| | Publicada | Nova |
|---|---|---|
| Instalador (MB) | $([math]::Round((Get-Item $antiga).Length/1MB)) | $([math]::Round((Get-Item $Nova).Length/1MB)) |
| Instalar (s) | $(Mediana $r.antiga) | $(Mediana $r.nova) |
Atualizar da publicada para a nova: $atualizar s; da nova para a seguinte: $seguinte s.
Instalada: $($fic.Count) ficheiros, $([math]::Round($fic.Sum/1MB)) MB
"@
# Muitos arranques seguidos: o instalador publicado fechava-se sozinho de vez em quando.
foreach ($i in 1..12) { Instalar $Nova | Out-Null }
$txt; $txt >> $env:GITHUB_STEP_SUMMARY

# Abre e fica aberta?
$app = Start-Process "$dir\$Nome.exe" -PassThru; Start-Sleep 25
$vivos = Get-Process -Name $Nome -ErrorAction SilentlyContinue
if (-not $vivos) { throw "$Nome fechou ao arrancar" }
"aberta: $($vivos.Count) processos, janela: $(($vivos | Where-Object MainWindowTitle | Select-Object -First 1).MainWindowTitle)"
# Atualizar com a app ABERTA (o caso real): tem de a fechar e instalar.
"atualizar com a app aberta: $(Instalar $Nova) s"
Get-Process -Name $Nome -ErrorAction SilentlyContinue | Stop-Process -Force

# Servidor local (só LPS Vendas): tudo o que a API precisa veio no pacote?
$zip = "$dir\resources\api.zip"
if (Test-Path $zip) {
  $x = "$env:RUNNER_TEMP\x"; New-Item -ItemType Directory $x | Out-Null
  $t = [Diagnostics.Stopwatch]::StartNew(); & "$env:SystemRoot\System32\tar.exe" -xf $zip -C $x; $t.Stop()
  "api.zip: $([math]::Round((Get-Item $zip).Length/1MB)) MB, $((Get-ChildItem $x -Recurse -File).Count) ficheiros, extraído em $([math]::Round($t.Elapsed.TotalSeconds,1)) s"
  # Base de dados a sério com o PostgreSQL do próprio instalador: esquema + arranque da API.
  $pg = "$dir\resources\pgsql\bin"; $d = "$env:LOCALAPPDATA\lps-pg"
  # O runner é administrador e o PostgreSQL recusa-se a correr assim: conta normal, como num posto.
  icacls $dir /grant '*S-1-5-32-545:(OI)(CI)RX' /T /C /Q | Out-Null; New-Item -ItemType Directory $d -Force | Out-Null; icacls $d /grant '*S-1-5-32-545:(OI)(CI)F' /Q | Out-Null
  & "$pg\initdb.exe" -D $d -U postgres -A trust -E UTF8 --locale=C 2>&1 | Select-Object -Last 6; "initdb: $LASTEXITCODE"
  if (-not (Test-Path "$d\PG_VERSION")) { throw "initdb nao criou a base" }
  Start-Process "$pg\pg_ctl.exe" -ArgumentList "-D `"$d`" -o `"-p 55999`" -l `"$d.log`" -w start" -NoNewWindow; Start-Sleep 8
  & "$pg\psql.exe" -p 55999 -U postgres -h 127.0.0.1 -c 'create database lps' 2>&1
  $env:DATABASE_URL = 'postgresql://postgres@127.0.0.1:55999/lps'; $env:DIRECT_URL = $env:DATABASE_URL
  $env:JWT_SECRET = 'x' * 48; $env:JWT_REFRESH_SECRET = 'y' * 48; $env:JWT_ACCESS_SECRET = 'z' * 48; $env:API_PREFIX = ''; $env:CONFIG_ENCRYPTION_KEY = 'c' * 64; $env:DEVICE_SERIES = 'LTST'; $env:PORT = '39555'; $env:NODE_ENV = 'production'; $env:NDOMBAXI_MODE = 'local'; $env:HOST = '127.0.0.1'; $env:RELEASE_SYNC = 'off'
  $env:ELECTRON_RUN_AS_NODE = '1'; $exe = "$dir\$Nome.exe"
  Push-Location "$x\api"
  $o = Start-Process $exe -ArgumentList 'node_modules\prisma\build\index.js', 'db', 'push', '--skip-generate', '--accept-data-loss' -PassThru -Wait -NoNewWindow -RedirectStandardOutput "$x\p.txt" -RedirectStandardError "$x\pe.txt"
  Get-Content "$x\p.txt", "$x\pe.txt" | Select-Object -Last 8; if ($o.ExitCode -ne 0) { throw 'prisma db push falhou' }
  foreach ($m in 'argon2', 'pdfkit', '@prisma/client') {
    $q = Start-Process $exe -ArgumentList '-e', "`"require('$m')`"" -PassThru -Wait -NoNewWindow; if ($q.ExitCode -ne 0) { throw "Falta o módulo $m" }
  }
  $a = Start-Process $exe -ArgumentList 'dist\main.js' -PassThru -NoNewWindow -RedirectStandardOutput "$x\a.txt" -RedirectStandardError "$x\ae.txt"
  $ok = $false; foreach ($i in 1..45) { Start-Sleep 2; try { $h = Invoke-RestMethod 'http://127.0.0.1:39555/health' -TimeoutSec 3; $ok = $true; break } catch { if ($a.HasExited) { break } } }
  if (-not $ok) { Get-Content "$x\a.txt", "$x\ae.txt" | Select-Object -Last 40; throw 'A API do servidor local não respondeu' }
  "servidor local: a API respondeu ($($h.status), base: $($h.db))"
  Stop-Process $a -Force -ErrorAction SilentlyContinue; & "$pg\pg_ctl.exe" -D $d stop -m immediate | Out-Null
  Pop-Location
}
"rebentou: $($script:rebentou | ConvertTo-Json -Compress)"
if ($script:falhou) { throw 'O instalador novo rebentou pelo menos uma vez' }
'OK'
exit 0
