import XCTest
import Vision

/// Fotografias limpas dos passos no Mac (Safari ▸ Partilhar ▸ Adicionar à Dock), em português, para a videoaula.
/// A folha de partilha do Mac pertence a outro programa e não aparece na árvore do Safari: lê-se a própria imagem.
final class VideoMacTests: XCTestCase {
  let safari = XCUIApplication(bundleIdentifier: "com.apple.Safari"); let dock = XCUIApplication(bundleIdentifier: "com.apple.dock")
  var chave = ""; var cenas: [[String: Any]] = []
  func pausa(_ s: TimeInterval) { Thread.sleep(forTimeInterval: s) }
  func lista(_ r: CGRect) -> [Double] { [r.minX, r.minY, r.width, r.height].map { (Double($0) * 10).rounded() / 10 } }
  func junta(_ a: XCTAttachment, _ nome: String) { a.name = "\(chave)__\(nome)"; a.lifetime = .keepAlways; add(a) }
  /// Todos os textos do ecrã e onde estão (em pontos, a contar de cima à esquerda).
  func textos(_ s: XCUIScreenshot) -> [(String, CGRect)] {
    var prop = CGRect(origin: .zero, size: s.image.size); guard let cg = s.image.cgImage(forProposedRect: &prop, context: nil, hints: nil) else { return [] }
    let p = VNRecognizeTextRequest(); p.recognitionLevel = .accurate; p.recognitionLanguages = ["pt-BR", "en-US"]; p.usesLanguageCorrection = false
    try? VNImageRequestHandler(cgImage: cg).perform([p]); let W = XCUIScreen.main.screenshot().image.size.width, H = s.image.size.height
    return (p.results ?? []).compactMap { o in guard let t = o.topCandidates(1).first?.string else { return nil }; let b = o.boundingBox; return (t, CGRect(x: b.minX * W, y: (1 - b.maxY) * H, width: b.width * W, height: b.height * H)) }
  }
  func le(_ frases: [String], _ espera: TimeInterval) -> CGRect? {
    let t = Date(); repeat { let v = textos(XCUIScreen.main.screenshot()); for f in frases { if let a = v.first(where: { $0.0.lowercased().folding(options: .diacriticInsensitive, locale: nil).contains(f) }) { return a.1 } }; pausa(1.5) } while Date().timeIntervalSince(t) < espera
    print("LIDO \(textos(XCUIScreen.main.screenshot()).map { $0.0 })"); return nil
  }
  /// Escreve o endereço e apaga o que o Safari completa sozinho (senão «…/» vira «…/kwanza»).
  func abre(_ url: String) { safari.typeKey("l", modifierFlags: .command); pausa(1); safari.typeText(url); safari.typeKey(.forwardDelete, modifierFlags: []); safari.typeText("\n") }
  func clica(_ r: CGRect) { let j = safari.windows.firstMatch; let o = j.frame; j.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: r.midX - o.minX, dy: r.midY - o.minY)).click() }
  func cena(_ nome: String, _ r: CGRect? = nil, _ texto: String = "") {
    let s = XCUIScreen.main.screenshot(); junta(XCTAttachment(data: s.pngRepresentation, uniformTypeIdentifier: "public.png"), nome)
    var c: [String: Any] = ["nome": nome, "ecra": [Double(s.image.size.width), Double(s.image.size.height)]]; if let r = r { c["alvo"] = lista(r); c["texto"] = texto }
    cenas.append(c); print("CENA \(nome) \(c)")
  }
  /// Quantas cores há no meio do ecrã: uma página por desenhar tem duas ou três.
  func cores() -> Int {
    guard let cg = XCUIScreen.main.screenshot().image.cgImage(forProposedRect: nil, context: nil, hints: nil) else { return 0 }; let w = 64, h = 40; var px = [UInt8](repeating: 0, count: w * h * 4)
    guard let c = CGContext(data: &px, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return 0 }
    c.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h)); var s = Set<Int>(); for y in 8..<32 { for x in 8..<40 { let i = (y * w + x) * 4; s.insert(Int(px[i] >> 3) << 10 | Int(px[i + 1] >> 3) << 5 | Int(px[i + 2] >> 3)) } }; return s.count
  }
  func gravar(_ url: String, app: String, chave k: String) {
    continueAfterFailure = false; chave = k; cenas = []
    defer { if let d = try? JSONSerialization.data(withJSONObject: cenas) { junta(XCTAttachment(data: d, uniformTypeIdentifier: "public.json"), "cenas") } }
    safari.launchArguments = ["-AppleLanguages", "(pt-PT)", "-AppleLocale", "pt_PT"]; safari.launch(); XCTAssertTrue(safari.wait(for: .runningForeground, timeout: 60)); pausa(4)
    abre(url); _ = safari.webViews.buttons.firstMatch.waitForExistence(timeout: 60); pausa(14)
    let j = safari.windows.firstMatch; print("JANELA \(j.frame) ecra \(XCUIScreen.main.screenshot().image.size)")
    // A janela ocupa o ecrã sem tapar a barra dos menus nem o Dock (é assim que a maioria das pessoas o usa)
    j.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0)).withOffset(CGVector(dx: 0, dy: 5)).doubleClick(); pausa(4); print("JANELA depois \(j.frame)")
    for v in 0..<4 { let n = cores(); print("CENA cores \(k) \(v): \(n) · textos \(safari.webViews.staticTexts.count)"); if ["vendas", "caixa"].contains(k) ? le([k == "caixa" ? "recuperar pin" : "recuperar password"], 15) != nil : n > 40 { break }; junta(XCTAttachment(data: XCUIScreen.main.screenshot().pngRepresentation, uniformTypeIdentifier: "public.png"), "0-branco-\(v)"); safari.typeKey("r", modifierFlags: .command); pausa(25) }
    let part = safari.toolbars.buttons.matching(NSPredicate(format: "identifier == 'ShareButton' OR label IN %@", ["Partilhar", "Share"])).firstMatch
    XCTAssertTrue(part.waitForExistence(timeout: 20), "sem Partilhar"); cena("1-site", part.frame, "Partilhar"); part.click(); pausa(5)
    var add = le(["ao dock", "a dock", "to dock", "à dock", "á dock", "dock"], 12)
    if add == nil { cena("2-sem-dock"); if let mais = le(["mais…", "mais...", "ver mais", "more"], 3) { clica(mais); pausa(3); add = le(["ao dock", "a dock", "to dock", "à dock", "á dock", "dock"], 10); cena("2-mais") } }
    if add == nil { // a mesma ação existe no menu Ficheiro: serve para saber que o Mac a tem
      safari.typeKey(.escape, modifierFlags: []); pausa(1); print("MENUS \(safari.menuBars.menuBarItems.allElementsBoundByIndex.map { $0.title })"); let f = safari.menuBars.menuBarItems.matching(NSPredicate(format: "title IN %@", ["Ficheiro", "File", "Arquivo"])).firstMatch
      if f.exists { f.click(); pausa(2); print("FICHEIRO \(f.menuItems.allElementsBoundByIndex.map { $0.title })"); cena("2-ficheiro") }
      return XCTFail("sem Adicionar à Dock")
    }
    cena("2-folha", add, "Adicionar à Dock"); clica(add!); pausa(7)
    let bt = safari.buttons.matching(NSPredicate(format: "title IN %@ OR label IN %@", ["Adicionar", "Add"], ["Adicionar", "Add"])).firstMatch
    cena("3-nome", bt.waitForExistence(timeout: 20) ? bt.frame : nil, "Adicionar"); XCTAssertTrue(bt.exists, "sem Adicionar"); bt.click(); pausa(9)
    let ic = dock.descendants(matching: .any).matching(NSPredicate(format: "title == %@ OR label == %@", app, app)).firstMatch; _ = ic.waitForExistence(timeout: 20); cena("4-dock", ic.exists ? ic.frame : nil, app); XCTAssertTrue(ic.exists, "sem ícone no Dock")
    ic.click(); pausa(20); cena("5-app")
  }
  func test1Kwanza() { gravar("https://loja.lpsvendas.com.de/kwanza", app: "LPS Kwanza", chave: "kwanza") }
  func test3Vendas() { gravar("https://admin.lpsvendas.com.de/?entrar=1", app: "LPS Vendas", chave: "vendas") }
  func test4Caixa() { gravar("https://caixa.lpsvendas.com.de/?entrar=1", app: "LPS Caixa", chave: "caixa") }
  func test2Loja() { gravar("https://loja.lpsvendas.com.de/", app: "LPS Loja", chave: "loja") }
}
