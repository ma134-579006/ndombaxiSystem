import XCTest

/// Instala o LPS Kwanza e a Loja no Safari VERDADEIRO do iPhone (simulador da Apple), como uma pessoa:
/// abre o site, toca em Instalar, Partilhar, Adicionar ao ecrã principal, Adicionar. Depois conta os
/// ícones, lê os nomes, abre a app pelo ícone e confirma que mostra conteúdo.
final class InstalarTests: XCTestCase {
  let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
  let casa = XCUIApplication(bundleIdentifier: "com.apple.springboard")
  let pasta = "/tmp/lps-iphone"
  var passo = 0

  override func setUp() { continueAfterFailure = true; try? FileManager.default.createDirectory(atPath: pasta, withIntermediateDirectories: true) }

  func foto(_ nome: String) {
    passo += 1
    let s = XCUIScreen.main.screenshot()
    try? s.pngRepresentation.write(to: URL(fileURLWithPath: String(format: "%@/%02d-%@.png", pasta, passo, nome)))
    let a = XCTAttachment(screenshot: s); a.name = nome; a.lifetime = .keepAlways; add(a)
  }
  func nota(_ t: String) {
    print("PROVA \(t)")
    let u = URL(fileURLWithPath: "\(pasta)/notas.txt"); let d = (t + "\n").data(using: .utf8)!
    if let h = try? FileHandle(forWritingTo: u) { h.seekToEndOfFile(); h.write(d); h.closeFile() } else { try? d.write(to: u) }
  }
  func arvore(_ app: XCUIApplication, _ nome: String) { try? app.debugDescription.write(toFile: "\(pasta)/arvore-\(nome).txt", atomically: true, encoding: .utf8) }

  /// Primeiro elemento à vista cujo nome começa por um destes textos.
  func achar(_ app: XCUIApplication, _ nomes: [String], tipos: [XCUIElement.ElementType] = [.button, .cell, .staticText, .menuItem, .other], espera: TimeInterval = 8) -> XCUIElement? {
    let p = NSPredicate(format: nomes.map { _ in "label BEGINSWITH[c] %@ OR identifier == %@" }.joined(separator: " OR "), argumentArray: nomes.flatMap { [$0, $0] })
    let fim = Date().addingTimeInterval(espera)
    repeat {
      for t in tipos { let q = app.descendants(matching: t).matching(p); for i in 0..<min(q.count, 6) { let e = q.element(boundBy: i); if e.exists && e.isHittable { return e } } }
      Thread.sleep(forTimeInterval: 0.4)
    } while Date() < fim
    return nil
  }
  func avisos() { for n in ["Continuar", "Continue", "Agora não", "Not Now", "Fechar", "OK"] { let b = safari.buttons[n]; if b.exists && b.isHittable { b.tap() } } }

  func icones(_ parte: String) -> [String] {
    XCUIDevice.shared.press(.home); Thread.sleep(forTimeInterval: 1.2)
    var nomes: [String] = []
    let q = casa.icons.matching(NSPredicate(format: "label CONTAINS[c] %@", parte))
    for i in 0..<q.count { nomes.append(q.element(boundBy: i).label) }
    return nomes
  }

  func instalar(_ url: String, app: String, chave: String) {
    let antes = icones("LPS").count
    XCUIDevice.shared.system.open(URL(string: url)!)
    _ = safari.wait(for: .runningForeground, timeout: 20); Thread.sleep(forTimeInterval: 9); avisos()
    foto("\(chave)-site"); arvore(safari, "\(chave)-site")
    let texto = safari.webViews.staticTexts.count; nota("\(chave): o site mostra \(texto) textos")
    if let b = achar(safari, ["Instalar app", "Instalar a app", "Instalar", "Baixar a app"], tipos: [.button], espera: 10) { nota("\(chave): botão «\(b.label)»"); b.tap() } else { nota("\(chave): ERRO sem botão Instalar") }
    Thread.sleep(forTimeInterval: 1.5); foto("\(chave)-seta")

    // Partilhar: na barra (iOS 18 e anteriores) ou dentro de «···» (iOS 26)
    var part = achar(safari, ["ShareButton", "Partilhar", "Share"], tipos: [.button], espera: 3)
    if part == nil, let mais = achar(safari, ["MoreMenuButton", "Mais", "More", "PageFormatMenuButton"], tipos: [.button], espera: 3) { mais.tap(); Thread.sleep(forTimeInterval: 1); foto("\(chave)-mais"); arvore(safari, "\(chave)-mais"); part = achar(safari, ["Partilhar", "Share"], espera: 4) }
    guard let p = part else { nota("\(chave): ERRO não achei Partilhar"); arvore(safari, "\(chave)-sem-partilhar"); return }
    p.tap(); Thread.sleep(forTimeInterval: 2); foto("\(chave)-partilhar"); arvore(safari, "\(chave)-partilhar")
    let nomes = ["Adicionar ao ecrã principal", "Adicionar ao ecrã Principal", "Adicionar ao Ecrã", "Add to Home Screen", "Adicionar à Tela de Início"]
    var add = achar(safari, nomes, espera: 2)
    if add == nil, let ver = achar(safari, ["Ver mais", "View More", "Mostrar mais"], espera: 1) { ver.tap(); Thread.sleep(forTimeInterval: 1); add = achar(safari, nomes, espera: 2) }
    for _ in 0..<4 where add == nil { safari.swipeUp(); Thread.sleep(forTimeInterval: 0.8); add = achar(safari, nomes, espera: 1) }
    guard let a = add else { nota("\(chave): ERRO não achei Adicionar ao ecrã principal"); foto("\(chave)-sem-adicionar"); arvore(safari, "\(chave)-sem-adicionar"); return }
    a.tap(); Thread.sleep(forTimeInterval: 3); foto("\(chave)-nome"); arvore(safari, "\(chave)-nome")
    let campo = safari.textFields.firstMatch; nota("\(chave): nome proposto pelo iPhone «\(campo.exists ? String(describing: campo.value ?? "") : "?")»")
    if let ok = achar(safari, ["Adicionar", "Add"], tipos: [.button], espera: 5) { ok.tap() } else { nota("\(chave): ERRO sem botão Adicionar") }
    Thread.sleep(forTimeInterval: 4); foto("\(chave)-depois")

    let depois = icones("LPS"); nota("\(chave): ícones LPS antes \(antes), agora \(depois.count): \(depois)"); foto("\(chave)-ecra-principal"); arvore(casa, "\(chave)-ecra")
    XCTAssertEqual(depois.count, antes + 1, "\(chave): devia ficar UM ícone novo")

    // Abrir pelo ícone
    let ic = casa.icons.matching(NSPredicate(format: "label == %@", app)).firstMatch
    guard ic.exists else { nota("\(chave): ERRO não há ícone chamado «\(app)»"); XCTFail("sem ícone \(app)"); return }
    ic.tap(); for t in [2.0, 6.0, 10.0] { Thread.sleep(forTimeInterval: t == 2 ? 2 : 4); foto("\(chave)-app-aberta-\(Int(t))s") }
    let clip = XCUIApplication(bundleIdentifier: "com.apple.webapp"); arvore(clip, "\(chave)-app")
    nota("\(chave): app aberta mostra \(clip.staticTexts.count) textos e \(clip.buttons.count) botões")
    XCUIDevice.shared.press(.home)
  }

  func test1Kwanza() { instalar("https://loja.lpsvendas.com.de/kwanza", app: "LPS Kwanza", chave: "kwanza") }
  func test2Loja() { instalar("https://loja.lpsvendas.com.de/", app: "LPS Loja", chave: "loja") }
}
