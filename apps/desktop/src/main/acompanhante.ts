/**
 * O ACOMPANHANTE DA ATUALIZAÇÃO (PowerShell, também o 2.0 do Windows 7).
 *
 * Nasce antes de a app fechar e fica vivo até ela reabrir na versão nova. Mostra sempre qualquer coisa no ecrã: entre a app
 * fechar e a janela do instalador aparecer passavam até 60 s num PC lento (o antivírus lê os 190 MB), sem nada à vista, e
 * parecia que a atualização tinha morrido. Passos:
 *   1. janela «A instalar a versão X» e sinal à app de que já pode fechar;
 *   2. a app fecha → corre o instalador (que tira a versão antiga e põe a nova, com a sua barra);
 *   3. confirma que o programa instalado é mesmo o da versão nova; se não, espera e repete (3 vezes);
 *   4. abre a app e confirma que abriu; se não, volta a abri-la.
 * Se nada resultar, não deixa ninguém sem programa: botões para instalar com o assistente ou abrir a versão que lá está.
 * Tudo fica escrito em userData/atualizacao.log. Os caminhos vêm em variáveis de ambiente (acentos e espaços no nome do utilizador).
 */
export const ACOMPANHANTE = String.raw`
$ErrorActionPreference = 'Continue'
function V($n) { return [Environment]::GetEnvironmentVariable($n) }
$pidApp = [int](V 'LPS_PID'); $inst = V 'LPS_INST'; $novo = V 'LPS_NOVO'; $atual = V 'LPS_ATUAL'
$versao = V 'LPS_VERSAO'; $log = V 'LPS_LOG'; $sinal = V 'LPS_SINAL'; $nome = V 'LPS_NOME'
$teste = (V 'LPS_TESTE') -eq '1'
function Nota($t) { try { [IO.File]::AppendAllText($log, (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ') + ' [acompanhante] ' + $t + [Environment]::NewLine) } catch { } }
function Vivo($id) { try { return -not [Diagnostics.Process]::GetProcessById($id).HasExited } catch { return $false } }
function VersaoDe($x) { try { if ([IO.File]::Exists($x)) { return [string][Diagnostics.FileVersionInfo]::GetVersionInfo($x).ProductVersion } } catch { }; return '' }
function Certa { $v = VersaoDe $novo; return ($v -eq $versao) -or $v.StartsWith($versao + '.') }
function Desistiu { return [IO.File]::Exists($sinal + '.nao') }
function Aberta {
  # 0 = não está a correr; 1 = a arrancar; 2 = já tem janela
  $r = 0; $base = [IO.Path]::GetFileNameWithoutExtension($novo)
  foreach ($p in [Diagnostics.Process]::GetProcessesByName($base)) { if ($r -lt 1) { $r = 1 }; try { if ($p.MainWindowHandle -ne [IntPtr]::Zero) { $r = 2 } } catch { } }
  return $r
}
function Correr($ficheiro, $argumentos) {
  $i = New-Object Diagnostics.ProcessStartInfo; $i.FileName = $ficheiro; $i.Arguments = $argumentos; $i.UseShellExecute = $false
  try { $i.WorkingDirectory = [IO.Path]::GetDirectoryName($ficheiro) } catch { }
  try { return [Diagnostics.Process]::Start($i) }
  catch {
    Nota ('não arrancou: ' + $_.Exception.Message)
    $i.UseShellExecute = $true
    try { return [Diagnostics.Process]::Start($i) } catch { Nota ('nem pela outra via: ' + $_.Exception.Message); return $null }
  }
}
if (Desistiu) { exit }

[void][Reflection.Assembly]::LoadWithPartialName('System.Windows.Forms'); [void][Reflection.Assembly]::LoadWithPartialName('System.Drawing')
[Windows.Forms.Application]::EnableVisualStyles()
$f = New-Object Windows.Forms.Form
$f.Text = $nome; $f.FormBorderStyle = 'FixedDialog'; $f.ControlBox = $false; $f.StartPosition = 'CenterScreen'; $f.TopMost = $true
$f.ClientSize = New-Object Drawing.Size(480, 150); $f.BackColor = [Drawing.Color]::White; $f.Font = New-Object Drawing.Font('Segoe UI', 10)
try { $f.Icon = [Drawing.Icon]::ExtractAssociatedIcon($atual) } catch { }
$t = New-Object Windows.Forms.Label; $t.SetBounds(24, 20, 432, 30); $t.Font = New-Object Drawing.Font('Segoe UI', 14, [Drawing.FontStyle]::Bold); $t.ForeColor = [Drawing.Color]::FromArgb(8, 13, 26)
$s = New-Object Windows.Forms.Label; $s.SetBounds(24, 54, 432, 44); $s.ForeColor = [Drawing.Color]::FromArgb(71, 85, 105)
$b = New-Object Windows.Forms.ProgressBar; $b.SetBounds(24, 108, 432, 14); $b.Style = 'Marquee'; $b.MarqueeAnimationSpeed = 30
$b1 = New-Object Windows.Forms.Button; $b1.SetBounds(24, 102, 200, 34); $b1.Text = 'Instalar com o assistente'; $b1.Visible = $false
$b2 = New-Object Windows.Forms.Button; $b2.SetBounds(236, 102, 130, 34); $b2.Text = 'Abrir o programa'; $b2.Visible = $false
$f.Controls.AddRange(@($t, $s, $b, $b1, $b2))
$t.Text = 'A instalar a versão ' + $versao
$s.Text = 'O ' + $nome + ' volta a abrir sozinho daqui a pouco. Não desligue o computador.'

$script:fase = 'fechar'; $script:t0 = Get-Date; $script:n = 0; $script:p = $null; $script:abri = 0; $script:morto = $false
function Fase($x) { $script:fase = $x; $script:t0 = Get-Date }
function Ha { return ((Get-Date) - $script:t0).TotalSeconds }
$b1.add_Click({ Nota 'assistente aberto pela pessoa'; $f.TopMost = $false; $f.WindowState = 'Minimized'; $x = Correr $inst ''; if ($x -ne $null) { $f.Close() } else { $f.WindowState = 'Normal' } })
$b2.add_Click({ $x = $novo; if (-not [IO.File]::Exists($x)) { $x = $atual }; Nota ('abrir pela pessoa: ' + $x); [void](Correr $x ''); $f.Close() })

$r = New-Object Windows.Forms.Timer; $r.Interval = 400
$r.add_Tick({
  switch ($script:fase) {
    'fechar' {
      if (Desistiu) { Nota 'a app escolheu outro caminho'; $r.Stop(); $f.Close(); return }
      if (-not (Vivo $pidApp)) { Nota ('app fechada em ' + [int](Ha) + ' s'); Fase 'instalar' }
      elseif ((Ha) -gt 25 -and -not $script:morto) { $script:morto = $true; Nota 'a app não fechou: fechada à força'; try { [Diagnostics.Process]::GetProcessById($pidApp).Kill() } catch { } }
      elseif ((Ha) -gt 40) { Fase 'instalar' }
    }
    'instalar' {
      $script:n++
      Nota ('instalador, tentativa ' + $script:n)
      $script:p = Correr $inst '/currentuser --updated'
      if ($script:p -eq $null) { Fase 'falha' } else { Fase 'esperar' }
    }
    'esperar' {
      if ($script:p.HasExited) {
        $f.Visible = $true
        $c = ''; try { $c = $script:p.ExitCode } catch { }
        Nota ('instalador acabou em ' + [int](Ha) + ' s, código ' + $c + ', instalada: ' + (VersaoDe $novo))
        if (Certa) { Fase 'abrir' } else { Fase 'falha' }
      } else {
        # A janela do instalador (com a sua barra) toma o lugar desta.
        $script:p.Refresh(); $com = $false; try { $com = $script:p.MainWindowHandle -ne [IntPtr]::Zero } catch { }
        if ($f.Visible -eq $com) { $f.Visible = -not $com }
        if ((Ha) -gt 900) { Nota 'instalador parado há 15 minutos: fechado'; try { $script:p.Kill() } catch { }; $f.Visible = $true; Fase 'falha' }
      }
    }
    'falha' {
      if ($script:n -ge 3) {
        Nota 'não foi possível instalar sozinho'
        $t.Text = 'A instalação não chegou ao fim'
        $s.Text = 'Os dados deste computador estão guardados. Carregue em «Instalar com o assistente» e siga os passos.'
        $b.Visible = $false; $b1.Visible = $true; $b2.Visible = [IO.File]::Exists($novo) -or [IO.File]::Exists($atual)
        Fase 'pessoa'
        if ($teste) { $f.Close() }
      } else {
        $s.Text = 'O Windows ainda tinha ficheiros ocupados. A tentar outra vez…'
        if ((Ha) -gt (4 * $script:n)) { Fase 'instalar' }
      }
    }
    'abrir' {
      $script:abri++
      $t.Text = 'Versão ' + $versao + ' instalada'; $s.Text = 'A abrir o ' + $nome + '…'
      [void](Correr $novo ''); Fase 'confirmar'
    }
    'confirmar' {
      $e = Aberta
      if ($e -eq 2) { Nota ('app aberta na versão ' + $versao); $r.Stop(); $f.Close() }
      elseif ($e -eq 0 -and (Ha) -gt 12) { if ($script:abri -lt 3) { Nota 'a app não abriu: a abrir outra vez'; Fase 'abrir' } else { Nota 'a app não abriu'; Fase 'falha'; $script:n = 3 } }
      elseif ((Ha) -gt 120) { Nota 'app a arrancar há 2 minutos'; $r.Stop(); $f.Close() }
    }
  }
})
$f.add_Shown({
  $f.Activate(); $f.Refresh(); [Windows.Forms.Application]::DoEvents()
  # Só agora a app sabe que há quem continue o trabalho por ela.
  try { [IO.File]::WriteAllText($sinal, [string]$PID) } catch { Nota ('sem sinal: ' + $_.Exception.Message) }
  Nota ('a postos para a versão ' + $versao)
  $script:t0 = Get-Date; $r.Start()
})
[void][Windows.Forms.Application]::Run($f)
`;
