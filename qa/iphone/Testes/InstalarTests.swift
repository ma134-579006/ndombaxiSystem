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
  func arvore(_ app: XCUIApplication, _ nome: String) {
    let t = app.debugDescription; try? t.write(toFile: "\(pasta)/arvore-\(nome).txt", atomically: true, encoding: .utf8)
    // Resumo no registo: só o que tem nome (assim lê-se sem descarregar nada).
    let linhas = t.split(separator: "\n").filter { $0.contains("label: '") || $0.contains("identifier: '") }.map { l -> String in
      let tipo = l.trimmingCharacters(in: .whitespaces).prefix(while: { $0 != "," }); let r = l.range(of: "identifier: '") ?? l.range(of: "label: '")
      return "\(tipo) \(r.map { String(l[$0.lowerBound...].prefix(90)) } ?? "")" }
    nota("  [\(nome)] " + linhas.prefix(18).joined(separator: " | "))
  }
  /// Endereço do site: o publicado, ou o que o workflow serve no próprio Mac.
  var site: String { (try? String(contentsOfFile: "/tmp/lps-site.txt", encoding: .utf8))?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "https://loja.lpsvendas.com.de" }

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
  // Um aviso pode desaparecer a meio: toca-se no sítio dele, sem o procurar outra vez.
  func avisos() { for n in ["Continuar", "Continue", "Agora não", "Not Now", "Fechar", "Close", "OK"] { let b = safari.buttons[n].firstMatch; if b.exists && b.isHittable, let r = try? b.snapshot().frame, r.height > 0 { toque(r) } } }

  func toque(_ r: CGRect) { safari.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: r.midX, dy: r.midY)).tap() }

  /// Abre um endereço no Safari. Até ao iOS 16.3 não há ordem para isso: o Safari arranca já com ele.
  func abrir(_ url: String) {
    if #available(iOS 16.4, *) { XCUIDevice.shared.system.open(URL(string: url)!) } else { safari.terminate(); safari.launchArguments = ["-u", url]; safari.launch() }
  }

  func icones(_ parte: String) -> [String] {
    XCUIDevice.shared.press(.home); Thread.sleep(forTimeInterval: 1.2)
    var nomes: [String] = []
    let q = casa.icons.matching(NSPredicate(format: "label CONTAINS[c] %@", parte))
    for i in 0..<q.count { nomes.append(q.element(boundBy: i).label) }
    return nomes
  }

  func instalar(_ url: String, app: String, chave: String) {
    // Um iPhone cheio demora: fecha-se a app web da prova anterior e lê-se o ecrã principal até dar duas vezes o mesmo.
    XCUIApplication(bundleIdentifier: "com.apple.webapp").terminate()
    var antes = icones("LPS").count; for _ in 0..<5 { let outra = icones("LPS").count; if outra == antes { break }; antes = outra }
    // Simulador acabado de ligar: abre-se primeiro o Safari, senão o endereço perde-se no arranque dele.
    if safari.state != .runningForeground { safari.launch(); _ = safari.wait(for: .runningForeground, timeout: 90); Thread.sleep(forTimeInterval: 3) }
    abrir(url); Thread.sleep(forTimeInterval: 2); let t0 = Date(); var repetiu = false
    func textos() -> Int { safari.state == .runningForeground ? safari.webViews.staticTexts.count : 0 }
    while textos() < 4 && Date().timeIntervalSince(t0) < 150 {
      if safari.state == .runningForeground { avisos() } else { _ = safari.wait(for: .runningForeground, timeout: 10) }
      if !repetiu && Date().timeIntervalSince(t0) > 25 { repetiu = true; nota("\(chave): o Safari não abriu o endereço à primeira, repete"); abrir(url) }
      let outra = safari.webViews.links["Tentar de novo"].firstMatch.exists ? safari.webViews.links["Tentar de novo"].firstMatch : safari.webViews.buttons["Tentar de novo"].firstMatch
      if textos() < 4, let onde = try? outra.snapshot().frame, onde.height > 0 { // o botão pode desaparecer a meio: a página acabou de abrir
        nota("\(chave): apareceu «Tentar de novo», toca nele"); foto("\(chave)-tentar"); if textos() < 4 { toque(onde) }; Thread.sleep(forTimeInterval: 5) }
      Thread.sleep(forTimeInterval: 1)
    }
    nota("\(chave): o site apareceu em \(Int(Date().timeIntervalSince(t0))) s"); Thread.sleep(forTimeInterval: 2); avisos()
    foto("\(chave)-site"); arvore(safari, "\(chave)-site")
    var texto = safari.webViews.staticTexts.count
    if texto == 0 { // 1.ª abertura do Safari: pode ter um ecrã de boas-vindas por cima
      let sb = casa.alerts.buttons.allElementsBoundByIndex.map { $0.label }; nota("\(chave): avisos do sistema \(sb)"); avisos(); Thread.sleep(forTimeInterval: 2)
      safari.terminate(); abrir(url); Thread.sleep(forTimeInterval: 10); avisos(); foto("\(chave)-site-2"); arvore(safari, "\(chave)-site-2"); texto = safari.webViews.staticTexts.count
    }
    nota("\(chave): o site mostra \(texto) textos, \(safari.webViews.count) páginas")
    if let b = achar(safari, ["Instalar app", "Instalar a app", "Instalar", "Baixar a app"], tipos: [.button], espera: 10) { nota("\(chave): botão «\(b.label)»"); b.tap() } else { nota("\(chave): ERRO sem botão Instalar"); XCTFail("sem botão Instalar") }
    // O Safari pode ficar com o primeiro toque (aviso «Translation Available» no iOS 26): como uma pessoa, toca outra vez.
    let cartao = safari.webViews.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "é a Apple que instala")).firstMatch
    if !cartao.waitForExistence(timeout: 6), let b = achar(safari, ["Instalar app", "Instalar a app"], tipos: [.button], espera: 5) { nota("\(chave): o guia não apareceu ao 1.º toque, toca outra vez"); b.tap() }
    XCTAssertTrue(cartao.waitForExistence(timeout: 10), "\(chave): o guia não apareceu"); foto("\(chave)-seta")

    // O guia tem de dizer o nome que ESTE iPhone mostra, na língua dele.
    let ingles = !(Locale.preferredLanguages.first ?? "pt").hasPrefix("pt"); let nomeBotao = ingles ? "Add to Home Screen" : "Adicionar ao ecrã principal"
    // (o iOS 27 junta a frase toda num só texto: basta que o nome lá esteja)
    let diz = safari.webViews.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", nomeBotao)).firstMatch.waitForExistence(timeout: 10); nota("\(chave): iPhone em \(Locale.preferredLanguages.first ?? "?"), o guia diz «\(nomeBotao)»: \(diz ? "sim" : "NÃO")"); XCTAssertTrue(diz, "\(chave): o guia não usa o nome que o iPhone mostra")

    // Partilhar: na barra (iOS 18 e anteriores) ou dentro de «···» (iOS 26)
    var part = achar(safari, ["ShareButton", "Partilhar", "Share"], tipos: [.button], espera: 3)
    if part == nil, let mais = achar(safari, ["PageMenuButton", "Menu Página", "Page Menu", "MoreMenuButton", "Mais", "More", "PageFormatMenuButton"], tipos: [.button], espera: 3) { mais.tap(); Thread.sleep(forTimeInterval: 1); foto("\(chave)-mais"); arvore(safari, "\(chave)-mais"); part = achar(safari, ["Partilhar", "Share"], espera: 4) }
    guard let p = part else { XCTFail("sem Partilhar"); nota("\(chave): ERRO não achei Partilhar"); arvore(safari, "\(chave)-sem-partilhar"); return }
    p.tap(); _ = achar(safari, ["Copiar", "Copy"], tipos: [.cell, .button], espera: 120); Thread.sleep(forTimeInterval: 1); foto("\(chave)-partilhar"); arvore(safari, "\(chave)-partilhar")
    let nomes = ["Adicionar ao ecrã principal", "Adicionar ao ecrã Principal", "Adicionar ao Ecrã", "Add to Home Screen", "Adicionar à Tela de Início"]
    // Só botões e células do iPhone: o nosso guia tem o mesmo texto escrito na página.
    let accoes: [XCUIElement.ElementType] = [.cell, .button]
    var add = achar(safari, nomes, tipos: accoes, espera: 2)
    // iOS 26: a lista abre-se no último botão da fila de baixo («Mais» até ao 26.2, «Ver mais» depois). Há outro «Mais», o das apps: não é esse.
    let abrir = safari.cells.matching(NSPredicate(format: "identifier == 'actionGroupCell' AND label IN %@", ["Ver mais", "View More", "Mais", "More"])).firstMatch
    if add == nil && abrir.exists { nota("\(chave): lista encolhida, toca em «\(abrir.label)»"); XCTAssertTrue(safari.webViews.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", abrir.label)).firstMatch.exists, "\(chave): o guia não fala do botão «\(abrir.label)»"); abrir.tap(); Thread.sleep(forTimeInterval: 2); foto("\(chave)-lista"); add = achar(safari, nomes, tipos: accoes, espera: 6) }
    for _ in 0..<4 where add == nil { safari.swipeUp(); Thread.sleep(forTimeInterval: 0.8); add = achar(safari, nomes, tipos: accoes, espera: 1) }
    guard let a = add else { XCTFail("sem Adicionar ao ecrã principal"); nota("\(chave): ERRO não achei Adicionar ao ecrã principal"); foto("\(chave)-sem-adicionar"); arvore(safari, "\(chave)-sem-adicionar"); return }
    a.tap(); _ = safari.textFields.firstMatch.waitForExistence(timeout: 60); Thread.sleep(forTimeInterval: 2); foto("\(chave)-nome"); arvore(safari, "\(chave)-nome")
    let campo = safari.textFields.firstMatch; nota("\(chave): nome proposto pelo iPhone «\(campo.exists ? String(describing: campo.value ?? "") : "?")»")
    // O botão certo tem este nome exato e só fica ativo quando a Apple acaba de ler o nome e o ícone.
    let ok = safari.buttons.matching(NSPredicate(format: "label IN %@", ["Adicionar", "Add"])).firstMatch; _ = ok.waitForExistence(timeout: 20)
    let pedido = Date(); while !(ok.exists && ok.isEnabled) && Date().timeIntervalSince(pedido) < 150 { Thread.sleep(forTimeInterval: 1) }
    nota("\(chave): o botão Adicionar ficou pronto em \(Int(Date().timeIntervalSince(pedido))) s")
    if ok.exists && ok.isEnabled { ok.tap() } else { nota("\(chave): ERRO sem botão Adicionar") }
    Thread.sleep(forTimeInterval: 4); foto("\(chave)-depois")

    var depois = icones("LPS"); for _ in 0..<10 where depois.count <= antes { Thread.sleep(forTimeInterval: 3); depois = icones("LPS") }
    nota("\(chave): ícones LPS antes \(antes), agora \(depois.count): \(depois)"); foto("\(chave)-ecra-principal"); arvore(casa, "\(chave)-ecra")
    XCTAssertEqual(depois.count, antes + 1, "\(chave): devia ficar UM ícone novo")

    // Abrir pelo ícone
    let ic = casa.icons.matching(NSPredicate(format: "label == %@", app)).firstMatch
    guard ic.exists else { nota("\(chave): ERRO não há ícone chamado «\(app)»"); XCTFail("sem ícone \(app)"); return }
    var virou = 0 // sem lugar na 1.ª página, o iPhone põe o ícone na seguinte: vira-se a página, como uma pessoa
    while !ic.isHittable && virou < 6 { casa.swipeLeft(); virou += 1; Thread.sleep(forTimeInterval: 1) }
    nota("\(chave): o ícone está na página \(virou + 1) do ecrã principal"); foto("\(chave)-icone")
    ic.tap(); let aberta = Date(); let clip = XCUIApplication(bundleIdentifier: "com.apple.webapp")
    _ = clip.wait(for: .runningForeground, timeout: 90); foto("\(chave)-app-aberta-0s"); Thread.sleep(forTimeInterval: 1); foto("\(chave)-app-aberta-1s"); Thread.sleep(forTimeInterval: 2); foto("\(chave)-app-aberta-3s")
    // O Mac do GitHub é lento (já demorou 68 s a passar e 96 s sem acabar de carregar): até 240 s para mostrar conteúdo. «A abrir…» sozinho não conta.
    while (clip.state != .runningForeground || clip.staticTexts.count < 5) && Date().timeIntervalSince(aberta) < 240 { Thread.sleep(forTimeInterval: 1) }
    let n = clip.staticTexts.count; Thread.sleep(forTimeInterval: 4); foto("\(chave)-app-aberta-fim"); arvore(clip, "\(chave)-app")
    nota("\(chave): app aberta mostra \(n) textos e \(clip.buttons.count) botões ao fim de \(Int(Date().timeIntervalSince(aberta))) s")
    XCTAssertGreaterThanOrEqual(n, 5, "\(chave): a app abriu sem conteúdo")
    // Fechar e abrir outra vez, como no dia a dia: tem de aparecer logo o logótipo (a 1.ª app web do simulador começa a preto).
    clip.terminate(); XCUIDevice.shared.press(.home); Thread.sleep(forTimeInterval: 2); for _ in 0..<6 where !ic.isHittable { casa.swipeLeft(); Thread.sleep(forTimeInterval: 1) }
    if ic.isHittable { ic.tap(); _ = clip.wait(for: .runningForeground, timeout: 60); for t in 1...4 { Thread.sleep(forTimeInterval: 1); foto("\(chave)-reabrir-\(t)s") } }
    // Voltar ao site e tocar outra vez em «Instalar»: mostra SEMPRE os passos (em 23/12/2026 ficava preso num aviso sem saída).
    XCUIDevice.shared.press(.home); safari.activate(); Thread.sleep(forTimeInterval: 2)
    let fechar = safari.webViews.buttons["Fechar"].firstMatch; if fechar.exists && fechar.isHittable { fechar.tap(); Thread.sleep(forTimeInterval: 1) }
    if let b = achar(safari, ["Instalar app", "Instalar a app"], tipos: [.button], espera: 15) { b.tap() }
    let outra = cartao.waitForExistence(timeout: 10); nota("\(chave): segundo toque em Instalar mostra os passos: \(outra ? "sim" : "NÃO")"); foto("\(chave)-segunda-vez"); XCTAssertTrue(outra, "\(chave): ao segundo toque os passos não aparecem")
    XCUIDevice.shared.press(.home)
  }

  /// Experiência: a folha «Partilhar» aberta pelo site (navigator.share) traz «Adicionar ao ecrã principal»?
  func test0Partilhar() {
    safari.launch(); _ = safari.wait(for: .runningForeground, timeout: 90); Thread.sleep(forTimeInterval: 4); avisos()
    for _ in 0..<3 where !safari.webViews.buttons["Partilhar teste"].firstMatch.exists { abrir("\(site)/partilhar.html"); _ = safari.webViews.buttons["Partilhar teste"].firstMatch.waitForExistence(timeout: 30) }
    guard let b = achar(safari, ["Partilhar teste"], tipos: [.button], espera: 60) else { nota("partilhar: a página não abriu"); return }
    b.tap(); let abriu = achar(safari, ["Copiar", "Copy"], tipos: [.cell, .button], espera: 40) != nil; foto("partilhar-folha")
    for _ in 0..<2 { safari.swipeUp(); Thread.sleep(forTimeInterval: 1) }
    let nomes = safari.cells.matching(NSPredicate(format: "identifier == 'actionGroupCell'")).allElementsBoundByIndex.map { $0.label }
    nota("partilhar: folha aberta \(abriu); botões \(nomes); tem o ecrã principal: \(nomes.contains { $0.contains("ecrã principal") || $0.contains("Home Screen") } ? "SIM" : "não")"); foto("partilhar-folha-2")
    safari.terminate()
  }

  func test1Kwanza() { instalar("\(site)/kwanza", app: "LPS Kwanza", chave: "kwanza") }
  func test2Loja() { instalar("\(site)/", app: "LPS Loja", chave: "loja") }
}
