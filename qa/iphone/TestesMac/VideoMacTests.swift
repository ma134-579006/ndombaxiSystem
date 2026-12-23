import XCTest

/// Fotografias limpas dos passos no Mac (Safari ▸ Partilhar ▸ Adicionar ao Dock), em português, para a videoaula.
final class VideoMacTests: XCTestCase {
  let safari = XCUIApplication(bundleIdentifier: "com.apple.Safari"); let dock = XCUIApplication(bundleIdentifier: "com.apple.dock")
  var pasta = ""; var cenas: [[String: Any]] = []
  func pausa(_ s: TimeInterval) { Thread.sleep(forTimeInterval: s) }
  func lista(_ r: CGRect) -> [Double] { [r.minX, r.minY, r.width, r.height].map { (Double($0) * 10).rounded() / 10 } }
  func cena(_ nome: String, _ alvo: XCUIElement? = nil) {
    let r = alvo.flatMap { try? $0.snapshot().frame }; let s = XCUIScreen.main.screenshot(); try? s.pngRepresentation.write(to: URL(fileURLWithPath: "\(pasta)/\(nome).png"))
    var c: [String: Any] = ["nome": nome, "ecra": [Double(s.image.size.width), Double(s.image.size.height)]]; if let r = r { c["alvo"] = lista(r); c["texto"] = alvo?.title.isEmpty == false ? alvo!.title : alvo?.label ?? "" }
    cenas.append(c); print("CENA \(nome) \(c)"); if let d = try? JSONSerialization.data(withJSONObject: cenas, options: [.prettyPrinted, .sortedKeys]) { try? d.write(to: URL(fileURLWithPath: "\(pasta)/cenas.json")) }
  }
  func gravar(_ url: String, app: String, chave: String) {
    continueAfterFailure = false; pasta = "\(NSHomeDirectory().components(separatedBy: "/Library/Containers").first ?? "/tmp")/lps-video/\(chave)"; cenas = []; try? FileManager.default.createDirectory(atPath: pasta, withIntermediateDirectories: true); print("PASTA \(pasta)")
    safari.launchArguments = ["-AppleLanguages", "(pt-PT)", "-AppleLocale", "pt_PT"]; safari.launch(); XCTAssertTrue(safari.wait(for: .runningForeground, timeout: 60)); pausa(4)
    safari.typeKey("l", modifierFlags: .command); safari.typeText(url + "\n"); _ = safari.webViews.buttons.firstMatch.waitForExistence(timeout: 60); pausa(14)
    safari.typeKey("f", modifierFlags: [.command, .control]); pausa(4) // ecrã inteiro: a janela ocupa tudo
    print("BOTOES \(safari.toolbars.buttons.allElementsBoundByIndex.prefix(20).map { "\($0.identifier)|\($0.label)|\($0.title)|\($0.frame)" })")
    let part = safari.toolbars.descendants(matching: .any).matching(NSPredicate(format: "label IN %@ OR title IN %@ OR identifier CONTAINS[c] 'share'", ["Partilhar", "Share"], ["Partilhar", "Share"])).firstMatch
    XCTAssertTrue(part.waitForExistence(timeout: 20), "sem Partilhar"); cena("1-site", part); part.click(); pausa(4)
    let add = safari.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Adicionar ao Dock' OR title BEGINSWITH 'Adicionar ao Dock' OR title BEGINSWITH 'Add to Dock' OR label BEGINSWITH 'Add to Dock'")).firstMatch
    if !add.waitForExistence(timeout: 15) { print("ARVORE \(safari.debugDescription.prefix(6000))"); cena("2-sem-dock"); return XCTFail("sem Adicionar ao Dock") }
    cena("2-folha", add); add.click(); pausa(6)
    let ok = safari.buttons.matching(NSPredicate(format: "title IN %@ OR label IN %@", ["Adicionar", "Add"], ["Adicionar", "Add"])).firstMatch; XCTAssertTrue(ok.waitForExistence(timeout: 30), "sem Adicionar")
    cena("3-nome", ok); ok.click(); pausa(8); safari.typeKey("f", modifierFlags: [.command, .control]); pausa(3)
    let ic = dock.descendants(matching: .any).matching(NSPredicate(format: "title == %@ OR label == %@", app, app)).firstMatch; _ = ic.waitForExistence(timeout: 20); cena("4-dock", ic.exists ? ic : nil)
    if ic.exists { ic.click(); pausa(14); cena("5-app") }
  }
  func test1Kwanza() { gravar("https://loja.lpsvendas.com.de/kwanza", app: "LPS Kwanza", chave: "kwanza") }
  func test2Loja() { gravar("https://loja.lpsvendas.com.de/", app: "LPS Loja", chave: "loja") }
}
