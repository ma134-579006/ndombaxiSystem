// O instalador e a app «nova» de brincar (compilados no CI com o csc do Windows). INSTALADOR: escolhe qual.
using System; using System.Drawing; using System.IO; using System.Reflection; using System.Windows.Forms;
[assembly: AssemblyVersion("9.9.9.0")] [assembly: AssemblyFileVersion("9.9.9.0")] [assembly: AssemblyInformationalVersion("9.9.9.0")]
static class Brincar {
  static string E(string n) { return Environment.GetEnvironmentVariable(n); }
  static int Conta(string f) { int n = File.Exists(f) ? int.Parse(File.ReadAllText(f)) : 0; File.WriteAllText(f, (++n).ToString()); return n; }
  static void Janela(string t, int ms, Color c) {
    Application.EnableVisualStyles(); var f = new Form { Text = t, Width = 460, Height = 190, StartPosition = FormStartPosition.CenterScreen, TopMost = true, BackColor = c };
    f.Controls.Add(new Label { Text = t, Left = 20, Top = 30, Width = 400, Height = 60, Font = new Font("Segoe UI", 14) });
    var r = new Timer { Interval = ms }; r.Tick += (s, e) => f.Close(); f.Shown += (s, e) => r.Start(); Application.Run(f);
  }
  [STAThread] static int Main(string[] a) {
    string o = E("LPS_F_DIR");
#if INSTALADOR
    int n = Conta(Path.Combine(o, "instalador.txt")); File.AppendAllText(Path.Combine(o, "args.txt"), string.Join(" ", a) + "\n");
    Janela("Instalação (tentativa " + n + ")", 2500, Color.White);
    if (n <= int.Parse(E("LPS_F_FALHAS") ?? "0")) return 2;
    var novo = E("LPS_NOVO"); Directory.CreateDirectory(Path.GetDirectoryName(novo)); File.Copy(E("LPS_F_APP"), novo, true); return 0;
#else
    int n = Conta(Path.Combine(o, "aberta.txt"));
    if (n <= int.Parse(E("LPS_F_APPFALHAS") ?? "0")) return 3; // rebenta ao abrir, sem janela
    Janela("App nova 9.9.9", 5000, Color.LightGreen); return 0;
#endif
  }
}
