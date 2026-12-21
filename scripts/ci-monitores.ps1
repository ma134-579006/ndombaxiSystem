# Liga dois monitores virtuais (Amyuni usbmmidd). SÓ para as máquinas de teste descartáveis do CI.
# O site do fabricante falha às vezes: há cópias, e o ficheiro tem de ser sempre exatamente o mesmo.
$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'
$sha = '629b51e9944762bae73948171c65d09a79595cf4c771a82ebc003fbba5b24f51'
$zip = "$env:RUNNER_TEMP\monitores.zip"; $dir = "$env:RUNNER_TEMP\monitores"; $certo = $false
foreach ($u in 'https://github.com/rustdesk-org/rdev/releases/download/usbmmidd_v2/usbmmidd_v2.zip',
  'https://www.amyuni.com/downloads/usbmmidd_v2.zip',
  'https://web.archive.org/web/2024id_/https://www.amyuni.com/downloads/usbmmidd_v2.zip') {
  try { Invoke-WebRequest $u -OutFile $zip -TimeoutSec 60 } catch { "sem resposta: $u"; continue }
  if ((Get-FileHash $zip -Algorithm SHA256).Hash -eq $sha) { "descarregado: $u"; $certo = $true; break }
  "ficheiro diferente do esperado: $u"
}
if (-not $certo) { throw 'Não foi possível obter o controlador dos monitores virtuais.' }
Expand-Archive $zip $dir -Force
$e = Get-ChildItem $dir -Recurse -Filter deviceinstaller64.exe | Select-Object -First 1
$contar = { [int](powershell -NoProfile -Command 'Add-Type -AssemblyName System.Windows.Forms; [Windows.Forms.Screen]::AllScreens.Count') }
Push-Location $e.DirectoryName
$ErrorActionPreference = 'Continue'
& $e.FullName install usbmmidd.inf usbmmidd
$n = 0
foreach ($i in 1..3) {
  Start-Process $e.FullName -ArgumentList 'enableidd', '1' -Wait -NoNewWindow; Start-Sleep 5
  DisplaySwitch.exe /extend; Start-Sleep 4
  $n = & $contar; "monitores: $n"; if ($n -ge 2) { break }
}
Pop-Location
if ($n -lt 2) { throw 'O Windows de teste ficou só com um monitor.' }
exit 0
