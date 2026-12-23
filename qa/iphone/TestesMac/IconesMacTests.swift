import XCTest

/// Experiência: que ícone usa o Safari do Mac ao adicionar à Dock? (qa/mac/icones.py: cada fonte tem a sua cor)
final class IconesMacTests: XCTestCase {
  func testIcones() {
    let v = VideoMacTests(); let safari = v.safari; safari.launchArguments = ["-AppleLanguages", "(pt-PT)", "-AppleLocale", "pt_PT"]; safari.launch(); _ = safari.wait(for: .runningForeground, timeout: 60); v.pausa(4)
    for (i, nome) in ["como-hoje", "sem-manifesto", "so-manifesto", "touch-180", "sem-raiz", "so-touch", "site-kwanza", "site-loja"].enumerated() {
      let url = nome == "site-kwanza" ? "https://loja.lpsvendas.com.de/kwanza" : nome == "site-loja" ? "https://loja.lpsvendas.com.de/?q=1" : "http://127.0.0.1:\(8100 + i)/"
      v.abre(url); v.pausa(nome.hasPrefix("site") ? 20 : 5)
      let part = safari.toolbars.buttons.matching(NSPredicate(format: "identifier == 'ShareButton' OR label IN %@", ["Partilhar", "Share"])).firstMatch; if !part.waitForExistence(timeout: 15) { print("SEM PARTILHAR \(nome)"); continue }
      foto("\(nome)-1"); part.click(); v.pausa(3)
      if let a = v.le(["dock"], 12) { v.clica(a); v.pausa(5); foto("\(nome)-2-janela"); print("ICONE \(nome): janela aberta") } else { print("SEM DOCK \(nome)"); foto("\(nome)-2-sem") }
      safari.typeKey(.escape, modifierFlags: []); v.pausa(1); safari.typeKey(.escape, modifierFlags: []); v.pausa(1)
    }
  }
  func foto(_ n: String) { let a = XCTAttachment(data: XCUIScreen.main.screenshot().pngRepresentation, uniformTypeIdentifier: "public.png"); a.name = "icones__\(n)"; a.lifetime = .keepAlways; add(a) }
}
