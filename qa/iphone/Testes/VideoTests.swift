import XCTest
import Vision

/// Fotografias limpas de cada passo, com o sítio exato de cada toque, para montar a videoaula (qa/videoaula).
/// Faz a instalação de verdade no Safari, em português, no site publicado. Não corre com os outros testes.
final class VideoTests: XCTestCase {
  let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
  let casa = XCUIApplication(bundleIdentifier: "com.apple.springboard")
  var pasta = "/tmp/lps-video"; var cenas: [[String: Any]] = []
  let ESPERA: TimeInterval = 90; var ecra = CGRect.zero

  func lista(_ r: CGRect) -> [Double] { [r.minX, r.minY, r.width, r.height].map { (Double($0) * 10).rounded() / 10 } }
  /// Guarda o ecrã como está e onde a pessoa toca a seguir.
  func cena(_ nome: String, _ alvo: XCUIElement? = nil, extra: XCUIElement? = nil, r visto: CGRect? = nil, texto: String = "") {
    let r = visto ?? alvo.flatMap { try? $0.snapshot().frame }; let e = extra.flatMap { $0.exists ? (try? $0.snapshot().frame) : nil }
    let s = XCUIScreen.main.screenshot(); try? s.pngRepresentation.write(to: URL(fileURLWithPath: "\(pasta)/\(nome).png"))
    var c: [String: Any] = ["nome": nome, "ecra": [Double(ecra.width), Double(ecra.height)]]
    if let r = r { c["alvo"] = lista(r); c["texto"] = alvo?.label ?? texto }; if let e = e { c["extra"] = lista(e) }
    if nome == "6-ecra" { c["apagar"] = casa.icons.matching(NSPredicate(format: "label CONTAINS 'Testes' OR label CONTAINS 'Casca'")).allElementsBoundByIndex.compactMap { try? $0.snapshot().frame }.filter { ecra.intersects($0) }.map(lista) } // a app de testes não existe no telemóvel do cliente
    cenas.append(c); print("CENA \(nome) \(c)")
    if let d = try? JSONSerialization.data(withJSONObject: cenas, options: [.prettyPrinted, .sortedKeys]) { try? d.write(to: URL(fileURLWithPath: "\(pasta)/cenas.json")) }
  }
  func primeiro(_ q: XCUIElementQuery, _ nomes: [String], _ espera: TimeInterval) -> XCUIElement? {
    let e = q.matching(NSPredicate(format: "label IN %@ OR identifier IN %@", nomes, nomes)).firstMatch; return e.waitForExistence(timeout: espera) ? e : nil
  }
  /// Quantas cores diferentes há no ecrã (sem a barra das horas): uma página ainda vazia tem uma ou duas.
  func cores() -> Int {
    guard let cg = XCUIScreen.main.screenshot().image.cgImage else { return 0 }; let w = 24, h = 48; var px = [UInt8](repeating: 0, count: w * h * 4)
    guard let c = CGContext(data: &px, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return 0 }
    c.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h)); var s = Set<Int>(); for i in (w * 5)..<(w * h) { s.insert(Int(px[i * 4] >> 3) << 10 | Int(px[i * 4 + 1] >> 3) << 5 | Int(px[i * 4 + 2] >> 3)) }; return s.count
  }
  func pausa(_ s: TimeInterval) { Thread.sleep(forTimeInterval: s) }
  /// Todos os textos do ecrã e onde estão, lidos da própria imagem.
  func textos() -> [(String, CGRect)] {
    guard let cg = XCUIScreen.main.screenshot().image.cgImage else { return [] }; let p = VNRecognizeTextRequest(); p.recognitionLevel = .accurate; p.recognitionLanguages = ["pt-BR", "en-US"]; p.usesLanguageCorrection = false; p.usesCPUOnly = true
    try? VNImageRequestHandler(cgImage: cg).perform([p]); let W = ecra.width, H = ecra.height
    return (p.results ?? []).compactMap { o in guard let t = o.topCandidates(1).first?.string else { return nil }; let b = o.boundingBox; return (t.lowercased().folding(options: .diacriticInsensitive, locale: nil), CGRect(x: b.minX * W, y: (1 - b.maxY) * H, width: b.width * W, height: b.height * H)) }
  }
  func toca(_ r: CGRect) { casa.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: r.midX, dy: r.midY)).tap() }
  func arrasta(_ de: CGFloat, _ ate: CGFloat) { let o = casa.coordinate(withNormalizedOffset: .zero); o.withOffset(CGVector(dx: ecra.width / 2, dy: ecra.height * de)).press(forDuration: 0.05, thenDragTo: o.withOffset(CGVector(dx: ecra.width / 2, dy: ecra.height * ate))) }
  /// A folha de partilha lida pela imagem: desliza, «Adicionar ao ecrã principal» e «Adicionar».
  func folhaPelaImagem(_ chave: String) {
    guard textos().contains(where: { $0.0.contains("copiar") }) else { cena("x-folha"); return XCTFail("\(chave): a folha não abriu") }
    var linha: CGRect?
    // No iPad a linha já está à vista, e deslizar fora da folha fechava-a.
    let ipad = ecra.width > 700; if !ipad { cena("3-folha") }
    for _ in 0..<6 { if !ipad { arrasta(0.82, 0.42) }; pausa(2.5); if let t = textos().first(where: { $0.0.contains("ecra principal") }), t.1.maxY < ecra.height - 50 { linha = t.1; break } }
    guard let l = linha else { cena("x-lista"); return XCTFail("\(chave): não achei a linha. \(textos().map { $0.0 })") }
    let margem = ecra.width * 0.041, fila = ipad ? CGRect(x: l.minX - 14, y: l.midY - 22, width: 344, height: 44) : CGRect(x: margem, y: l.midY - 22, width: ecra.width - margem * 2, height: 44) // a linha inteira, não só o texto
    cena("4-lista", r: fila, texto: "Adicionar ao ecrã principal"); toca(fila); pausa(9)
    guard let ok = textos().filter({ $0.0.hasPrefix("adicionar") && !$0.0.contains("ecra") && $0.1.minY < ecra.height * 0.3 }).max(by: { $0.1.minX < $1.1.minX })?.1 else { cena("x-nome"); return XCTFail("\(chave): sem Adicionar. \(textos().map { $0.0 })") }
    let bt = ok.insetBy(dx: -8, dy: -10); cena("5-nome", r: bt, texto: "Adicionar"); toca(bt); pausa(6)
  }

  func gravar(_ url: String, app: String, chave: String) {
    continueAfterFailure = false; pasta = "/tmp/lps-video/\(chave)"; cenas = []; try? FileManager.default.createDirectory(atPath: pasta, withIntermediateDirectories: true); ecra = casa.frame
    safari.launch(); _ = safari.wait(for: .runningForeground, timeout: ESPERA); pausa(4)
    // A página certa tem de estar mesmo aberta (o simulador às vezes dá «O Safari não consegue abrir a página»)
    let certo = safari.webViews.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", chave == "loja" ? "Abrir loja" : chave == "kwanza" ? "Compra às lojas" : "Recuperar")).firstMatch
    // A entrada da gestão, aberta pela gravação anterior, tem os mesmos textos da caixa; só ela tem «Voltar ao Site»
    let daGestao = safari.webViews.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Voltar ao")).firstMatch
    for _ in 0..<4 {
      if #available(iOS 16.4, *) { XCUIDevice.shared.system.open(URL(string: url)!) } else { try? url.write(toFile: "/tmp/lps-video/abrir", atomically: true, encoding: .utf8) } // quem abre é o Mac (videoaula-fotos.yml)
      let t0 = Date(); while Date().timeIntervalSince(t0) < 90 && !(certo.exists && (chave != "caixa" || !daGestao.exists)) { pausa(1) }
      if certo.exists && (chave != "caixa" || !daGestao.exists) { break }
    }
    XCTAssertTrue(certo.exists && (chave != "caixa" || !daGestao.exists), "\(chave): a página não abriu")
    pausa(14) // as imagens dos produtos acabam de chegar
    for n in ["Fechar", "Agora não", "Continuar"] { let b = safari.buttons[n].firstMatch; if b.exists && !safari.webViews.buttons[n].exists { b.tap(); pausa(1) } }

    // 1. A porta para o «Partilhar»: o botão (iOS 18 e anteriores), «Mais» (iOS 26) ou o menu da página (iOS 27).
    if let direto = primeiro(safari.buttons, ["ShareButton", "Partilhar"], 3), direto.isHittable { cena("1-site", direto); direto.tap() }
    else {
      let q = safari.buttons.allElementsBoundByIndex.filter { $0.isHittable }.map { "\($0.identifier)|\($0.label)|\($0.frame)" }; print("BOTOES \(q)")
      guard let porta = primeiro(safari.buttons, ["PageMenuButton", "Menu Página", "PageFormatMenuButton", "MoreMenuButton", "Mais"], 10) else { return XCTFail("não achei o botão que abre o menu") }
      cena("1-site", porta); porta.tap(); pausa(2)
      guard let part = primeiro(safari.buttons, ["ShareButton", "Partilhar"], 15) else { cena("2-menu-sem-partilhar"); return XCTFail("o menu não tem Partilhar") }
      cena("2-menu", part); part.tap()
    }
    // 2. A folha da Apple
    if primeiro(safari.cells, ["Copiar"], 30) == nil { folhaPelaImagem(chave); ícone(app, chave); return } // iOS 15: a folha vê-se mas não aparece na árvore
    pausa(5)
    let nome = "Adicionar ao ecrã principal"; let add = safari.cells[nome].firstMatch
    let abre = safari.cells.matching(NSPredicate(format: "identifier == 'actionGroupCell' AND label IN %@", ["Ver mais", "Mais"])).firstMatch
    if !(add.exists && add.isHittable) && abre.exists { cena("3-folha", abre); abre.tap(); pausa(2) } else if !(add.exists && add.isHittable) { cena("3-folha") }
    let folha = safari.otherElements["ActivityListView"].firstMatch // no iPad a folha é uma janela pequena: desliza-se nela, não na página
    for _ in 0..<5 where !(add.exists && add.isHittable) { (folha.exists ? folha : safari).swipeUp(velocity: .slow); pausa(1.5) }
    XCTAssertTrue(add.exists && add.isHittable, "não achei \(nome)"); cena("4-lista", add); add.tap()
    // 3. Nome e «Adicionar»
    let ok = safari.buttons["Adicionar"].firstMatch; _ = safari.textFields.firstMatch.waitForExistence(timeout: ESPERA)
    for _ in 0..<60 where !(ok.exists && ok.isEnabled) { pausa(1) }
    for b in [safari.buttons["Continuar"].firstMatch, casa.buttons["Continuar"].firstMatch] where b.exists && b.isHittable { b.tap(); pausa(1) } // dica do teclado
    pausa(8); cena("5-nome", ok, extra: safari.switches.firstMatch); ok.tap(); pausa(5)
    ícone(app, chave)
  }
  /// 4. O ícone e a app
  func ícone(_ app: String, _ chave: String) {
    XCUIDevice.shared.press(.home); pausa(2); let ic = casa.icons.matching(NSPredicate(format: "label == %@", app)).firstMatch; XCTAssertTrue(ic.waitForExistence(timeout: 60), "sem ícone")
    for _ in 0..<6 where !ic.isHittable { casa.swipeLeft(); pausa(1.5) }
    pausa(2); cena("6-ecra", ic); ic.tap()
    let clip = XCUIApplication(bundleIdentifier: "com.apple.webapp"); _ = clip.wait(for: .runningForeground, timeout: ESPERA)
    pausa(6); let t0 = Date(); var cheio = 0 // a animação de abrir ainda mostra o ecrã principal: só conta depois de assentar, e duas vezes seguidas
    while cheio < 2 && Date().timeIntervalSince(t0) < 240 { cheio = cores() >= (["vendas", "caixa"].contains(chave) ? 12 : 40) ? cheio + 1 : 0; pausa(3) }
    print("CENA abrir \(chave): \(cores()) cores aos \(Int(Date().timeIntervalSince(t0))) s"); pausa(20); cena("7-app"); XCUIDevice.shared.press(.home); safari.terminate()
  }
  func test1Kwanza() { gravar("https://loja.lpsvendas.com.de/kwanza", app: "LPS Kwanza", chave: "kwanza") }
  // O ecrã de entrada tem poucas cores: conta-se como aberto mais cedo (ícone())
  func test3Vendas() { gravar("https://admin.lpsvendas.com.de/?entrar=1", app: "LPS Vendas", chave: "vendas") }
  func test4Caixa() { gravar("https://caixa.lpsvendas.com.de/?entrar=1", app: "LPS Caixa", chave: "caixa") }
  func test2Loja() { gravar("https://loja.lpsvendas.com.de/", app: "LPS Loja", chave: "loja") }
}
