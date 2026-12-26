# Cria a chave nova das apps Android e guarda-a nos segredos do GitHub. Corre UMA vez, no teu computador.
# A chave e a palavra-passe ficam em Documentos\lps-chave-android: guarda uma cópia fora do computador.
$ErrorActionPreference = 'Stop'
$repo = 'ma134-579006/ndombaxiSystem'
$pasta = Join-Path $env:USERPROFILE 'Documents\lps-chave-android'
$chave = Join-Path $pasta 'lps-android.p12'; $senhaF = Join-Path $pasta 'palavra-passe.txt'
$keytool = (Get-Command keytool -ErrorAction SilentlyContinue).Source
if (-not $keytool) { $keytool = (Get-ChildItem 'C:\Program Files\Eclipse Adoptium\*\bin\keytool.exe' | Select-Object -Last 1).FullName }
if (-not $keytool) { throw 'Falta o Java (keytool).' }
New-Item -ItemType Directory -Force $pasta | Out-Null
if (-not (Test-Path $chave)) {
  $b = New-Object byte[] 24; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
  $env:LPS_SENHA = [Convert]::ToBase64String($b) -replace '[+/=]', 'x'
  & $keytool -genkeypair -keystore $chave -storetype PKCS12 -alias lps -keyalg RSA -keysize 3072 -validity 10950 -dname 'CN=LPS Vendas' -storepass:env LPS_SENHA
  if ($LASTEXITCODE) { throw 'Não foi possível criar a chave.' }
  Set-Content -LiteralPath $senhaF -Value $env:LPS_SENHA -NoNewline -Encoding ascii
}
[Convert]::ToBase64String([IO.File]::ReadAllBytes($chave)) | gh secret set LPS_ANDROID_KEY_B64 -R $repo
(Get-Content -LiteralPath $senhaF -Raw).Trim() | gh secret set LPS_ANDROID_KEY_PASS -R $repo
if ($LASTEXITCODE) { throw 'Não foi possível gravar os segredos no GitHub.' }
$env:LPS_SENHA = $null
Write-Host "Feito. Guarda uma cópia da pasta $pasta numa pen ou noutro sítio seguro."
