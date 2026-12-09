#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Empacota o Task REC para um cliente da AIA Tech.

Gera, dentro de  <saida>/Task REC - <Cliente>/ :
  Task REC/                      pasta que vai dentro do zip
     task-rec.html               o app, com o preset do cliente gravado em #taskrec-preset
     COMO INSTALAR.pdf           guia visual (assets/guia.html -> PDF)
     PROMPT DE INSTALAÇÃO.txt    texto que o cliente cola no Claude
  Task REC - <Cliente>.zip       o zip da pasta "Task REC/"
  COMO INSTALAR.pdf              o mesmo guia, ao lado do zip (para mandar junto)

Uso:
  python3 empacotar.py --cliente "Horizonte Contabilidade" [--logo logo.png] [--cor "#0B5FFF"]
                       [--versao 1.0.0] [--contato "WhatsApp da AIA: (xx) xxxx-xxxx"]
                       [--html caminho/task-rec.html] [--saida pasta] [--previa pasta-png]
                       [--navegador caminho/do/chrome-ou-edge]

Precisa de Python 3.8+ e, para o PDF, Node 18+ com Playwright (ou Microsoft Edge / Google Chrome
instalado, usado como alternativa). Nada aqui usa ou grava senhas.
"""
import argparse
import base64
import datetime as dt
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

SKILL_DIR = Path(__file__).resolve().parent.parent
ASSETS = SKILL_DIR / "assets"
DEFAULT_HTML = (SKILL_DIR / ".." / ".." / "dist" / "task-rec.html").resolve()

PRESET_RE = re.compile(r'(<script\b[^>]*\bid=["\']taskrec-preset["\'][^>]*>)(.*?)(</script>)', re.S | re.I)
LOGO_TYPES = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".svg": "image/svg+xml"}
MAX_LOGO_BYTES = 400 * 1024          # depois de reduzir; o preset vai dentro do HTML
SECRET_PATTERNS = [
    re.compile(r"sk-ant-[A-Za-z0-9_\-]{10,}"),
    re.compile(r"-----BEGIN (?:RSA |EC |OPENSSH |)PRIVATE KEY-----"),
    re.compile(r"\bAKIA[0-9A-Z]{16}\b"),
    re.compile(r"\bghp_[A-Za-z0-9]{30,}\b"),
    re.compile(r"\bxox[baprs]-[A-Za-z0-9-]{10,}\b"),
]
TXT_NAME = "PROMPT DE INSTALAÇÃO.txt"
PDF_NAME = "COMO INSTALAR.pdf"
APP_NAME = "task-rec.html"
FOLDER = "Task REC"


class Falha(Exception):
    """Erro com mensagem em português para quem está empacotando."""


def info(msg):
    print(msg, flush=True)


# ------------------------------------------------------------------ validação dos argumentos
def limpar_cliente(nome):
    nome = re.sub(r"[\x00-\x1f\x7f]", " ", nome or "")
    nome = re.sub(r"\s+", " ", nome).strip()
    if not nome:
        raise Falha("Informe o nome do cliente com --cliente \"Nome da Empresa\".")
    if len(nome) > 80:
        raise Falha("O nome do cliente está muito longo (máximo 80 letras).")
    return nome


def nome_de_arquivo(nome):
    """Nome seguro para Windows/macOS: tira < > : \" / \\ | ? * e pontos/espaços no fim."""
    s = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "", nome)
    s = re.sub(r"\s+", " ", s).strip().rstrip(". ")
    if not s:
        s = "Cliente"
    if s.upper() in {"CON", "PRN", "AUX", "NUL"} or re.fullmatch(r"(?i)(COM|LPT)[1-9]", s):
        s = s + " (cliente)"
    return s


def normalizar_cor(cor):
    if not cor:
        return ""
    c = cor.strip()
    if not c.startswith("#"):
        c = "#" + c
    m = re.fullmatch(r"#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})", c)
    if not m:
        raise Falha("Cor inválida: %r. Use o formato #RRGGBB, por exemplo #0B5FFF." % cor)
    h = m.group(1)
    if len(h) == 3:
        h = "".join(ch * 2 for ch in h)
    return "#" + h.lower()


def ler_logo(caminho):
    """Lê PNG/JPG/SVG e devolve um data URL. Reduz imagens grandes se o Pillow estiver instalado."""
    if not caminho:
        return ""
    p = Path(caminho).expanduser()
    if not p.is_file():
        raise Falha("Não achei o arquivo da logo: %s" % p)
    ext = p.suffix.lower()
    if ext not in LOGO_TYPES:
        raise Falha("A logo precisa ser PNG, JPG ou SVG (recebi %s)." % (ext or "sem extensão"))
    data = p.read_bytes()
    mime = LOGO_TYPES[ext]
    if ext == ".svg":
        txt = data.decode("utf-8", "replace")
        if "<svg" not in txt:
            raise Falha("O arquivo SVG da logo não parece ser um SVG válido.")
        if re.search(r"<script|\son[a-z]+\s*=|javascript:", txt, re.I):
            raise Falha("A logo SVG tem código (script). Exporte a logo de novo como SVG simples ou PNG.")
    else:
        sig_ok = data[:8] == b"\x89PNG\r\n\x1a\n" if ext == ".png" else data[:3] == b"\xff\xd8\xff"
        if not sig_ok:
            raise Falha("O arquivo da logo não é um %s de verdade." % ext.upper().lstrip("."))
        if len(data) > 150 * 1024:
            data, mime = reduzir_imagem(data, mime)
    if len(data) > MAX_LOGO_BYTES:
        raise Falha("A logo ficou com %d KB. Use um arquivo menor (até %d KB), de preferência PNG com "
                    "fundo transparente e uns 600 pixels de largura." % (len(data) // 1024, MAX_LOGO_BYTES // 1024))
    return "data:%s;base64,%s" % (mime, base64.b64encode(data).decode("ascii"))


def reduzir_imagem(data, mime):
    try:
        from PIL import Image  # opcional
    except Exception:
        return data, mime
    try:
        im = Image.open(io.BytesIO(data))
        im.load()
        im.thumbnail((640, 320))
        out = io.BytesIO()
        if mime == "image/png" or im.mode in ("RGBA", "LA", "P"):
            im.save(out, "PNG", optimize=True)
            mime = "image/png"
        else:
            im.convert("RGB").save(out, "JPEG", quality=88, optimize=True)
        smaller = out.getvalue()
        return (smaller, mime) if len(smaller) < len(data) else (data, mime)
    except Exception:
        return data, mime


# ------------------------------------------------------------------ HTML do app
def ler_app(caminho):
    if caminho:
        p = Path(caminho).expanduser().resolve()
    else:
        p = DEFAULT_HTML
        if not p.is_file():
            raise Falha("Não achei o app montado em %s.\nRode  python3 build.py  na pasta do projeto "
                        "ou informe o arquivo com --html caminho/task-rec.html" % p)
    if not p.is_file():
        raise Falha("Não achei o arquivo do app: %s" % p)
    html = p.read_text(encoding="utf-8")
    if len(PRESET_RE.findall(html)) != 1:
        raise Falha("Este arquivo não parece ser o Task REC montado: falta (ou sobra) a etiqueta "
                    "<script id=\"taskrec-preset\">. Monte de novo com build.py.")
    if "<title>Task REC</title>" not in html or "claude-artifacts-manifest" not in html:
        raise Falha("Este arquivo não parece ser o Task REC montado (título ou manifesto ausentes).")
    for rx in SECRET_PATTERNS:
        if rx.search(html):
            raise Falha("Parei por segurança: o app contém algo com cara de senha ou chave secreta "
                        "(padrão %s). Confira o código antes de empacotar." % rx.pattern[:24])
    return p, html


def detectar_versao(html):
    m = re.search(r"TR\.version\s*=\s*['\"]([0-9][0-9A-Za-z.\-+]*)['\"]", html)
    return m.group(1) if m else "1.0.0"


def json_para_script(obj):
    """JSON seguro dentro de <script type=application/json>: < > & e separadores de linha escapados."""
    s = json.dumps(obj, ensure_ascii=False, separators=(",", ":"))
    return (s.replace("<", "\\u003c").replace(">", "\\u003e").replace("&", "\\u0026")
             .replace("\u2028", "\\u2028").replace("\u2029", "\\u2029"))


def injetar_preset(html, preset):
    payload = json_para_script(preset)
    novo = PRESET_RE.sub(lambda m: m.group(1) + payload + m.group(3), html, count=1)
    m = PRESET_RE.search(novo)
    if not m or json.loads(m.group(2)) != preset:
        raise Falha("Não consegui conferir o preset depois de gravar (erro interno).")
    return novo


# ------------------------------------------------------------------ textos
def montar_prompt(cliente, versao, data_br):
    tpl = (ASSETS / "prompt-instalacao.txt").read_text(encoding="utf-8")
    txt = tpl.replace("{{CLIENTE}}", cliente).replace("{{VERSAO}}", versao).replace("{{DATA}}", data_br)
    if "{{" in txt:
        raise Falha("Sobrou um marcador {{…}} no texto de instalação (erro no modelo).")
    return txt


def gravar_txt_windows(caminho, texto):
    """UTF-8 com BOM e quebras CRLF: abre certinho no Bloco de Notas e no TextEdit."""
    t = texto.replace("\r\n", "\n").replace("\n", "\r\n")
    caminho.write_bytes(b"\xef\xbb\xbf" + t.encode("utf-8"))


# ------------------------------------------------------------------ PDF
def achar_navegador(explicito=None):
    if explicito:
        p = Path(explicito)
        if p.is_file():
            return str(p)
        raise Falha("Não achei o navegador informado em --navegador: %s" % explicito)
    cands = []
    if os.name == "nt":
        for base in (os.environ.get("ProgramFiles(x86)"), os.environ.get("ProgramFiles"), os.environ.get("LOCALAPPDATA")):
            if base:
                cands += [Path(base) / "Microsoft/Edge/Application/msedge.exe",
                          Path(base) / "Google/Chrome/Application/chrome.exe"]
    elif sys.platform == "darwin":
        cands += [Path("/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"),
                  Path("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
                  Path("/Applications/Chromium.app/Contents/MacOS/Chromium")]
    for c in cands:
        if c.is_file():
            return str(c)
    for name in ("microsoft-edge", "google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "msedge", "chrome"):
        w = shutil.which(name)
        if w:
            return w
    return None


def gerar_pdf(guia_html, pdf_out, previa=None, navegador=None):
    """1º Node + Playwright (scripts/guia-pdf.mjs); 2º Edge/Chrome em modo headless."""
    node = shutil.which("node")
    script = SKILL_DIR / "scripts" / "guia-pdf.mjs"
    motivo = ""
    if node and not navegador:
        cmd = [node, str(script), "--in", str(guia_html), "--out", str(pdf_out)]
        if previa:
            cmd += ["--png", str(previa)]
        r = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
        if r.returncode == 0 and pdf_ok(pdf_out):
            for linha in r.stderr.strip().splitlines():
                info("  (aviso do gerador de PDF) " + linha)
            return "playwright"
        motivo = (r.stderr or r.stdout).strip().splitlines()[-1:] or [""]
        motivo = motivo[0]
        if r.returncode != 2:
            raise Falha("O gerador do PDF falhou: %s" % motivo)
    elif not node and not navegador:
        motivo = "Node não encontrado"
    exe = achar_navegador(navegador)
    if not exe:
        raise Falha("Não consegui gerar o PDF (%s).\nInstale o Node 18+ e o Playwright "
                    "(npm i playwright && npx playwright install chromium) ou o Microsoft Edge / Google Chrome."
                    % (motivo or "sem navegador"))
    info("  Gerando o PDF com o navegador instalado (%s)…" % Path(exe).name)
    with tempfile.TemporaryDirectory(prefix="taskrec-perfil-") as perfil:
        cmd = [exe, "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
               "--user-data-dir=" + perfil, "--no-pdf-header-footer", "--print-to-pdf-no-header",
               "--virtual-time-budget=10000", "--run-all-compositor-stages-before-draw",
               "--print-to-pdf=" + str(pdf_out), Path(guia_html).resolve().as_uri()]
        if sys.platform.startswith("linux") and hasattr(os, "geteuid") and os.geteuid() == 0:
            cmd.insert(1, "--no-sandbox")  # Chrome recusa rodar como root sem isso (servidores/containers)
        try:
            r = subprocess.run(cmd, capture_output=True, text=True, timeout=120, encoding="utf-8", errors="replace")
        except subprocess.TimeoutExpired:
            raise Falha("O navegador demorou demais para gerar o PDF.")
    if not pdf_ok(pdf_out):
        raise Falha("O navegador não gerou o PDF. Saída: %s" % ((r.stderr or r.stdout).strip()[-300:]))
    if previa:
        info("  (as prévias em PNG só saem com Node + Playwright)")
    return "navegador"


def pdf_ok(p):
    p = Path(p)
    return p.is_file() and p.stat().st_size > 20000 and p.read_bytes()[:5] == b"%PDF-"


def preparar_guia(tmpdir, dados):
    tpl = (ASSETS / "guia.html").read_text(encoding="utf-8")
    rx = re.compile(r'(<script type="application/json" id="guia-dados">)(.*?)(</script>)', re.S)
    if len(rx.findall(tpl)) != 1:
        raise Falha("O modelo do guia (assets/guia.html) está sem a etiqueta guia-dados.")
    html = rx.sub(lambda m: m.group(1) + json_para_script(dados) + m.group(3), tpl, count=1)
    out = Path(tmpdir) / "guia.html"
    out.write_text(html, encoding="utf-8")
    return out


# ------------------------------------------------------------------ pastas e zip
def limpar_pasta_nossa(pasta):
    """Apaga só os nossos arquivos (nunca outra coisa) para refazer a pasta."""
    if not pasta.exists():
        return
    conhecidos = {APP_NAME, PDF_NAME, TXT_NAME}
    estranhos = [x.name for x in pasta.iterdir() if x.name not in conhecidos]
    if estranhos:
        raise Falha("A pasta %s já existe e tem arquivos que não são do empacotador (%s). "
                    "Escolha outra --saida ou tire esses arquivos de lá." % (pasta, ", ".join(sorted(estranhos)[:5])))
    for x in pasta.iterdir():
        x.unlink()


def zipar(pasta_app, zip_path):
    agora = dt.datetime.now().timetuple()[:6]
    tmp = zip_path.with_name(zip_path.name + ".tmp")
    with zipfile.ZipFile(tmp, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        d = zipfile.ZipInfo(FOLDER + "/", date_time=agora)
        d.external_attr = (0o40755 << 16) | 0x10
        z.writestr(d, b"")
        for nome in (APP_NAME, PDF_NAME, TXT_NAME):
            zi = zipfile.ZipInfo(FOLDER + "/" + nome, date_time=agora)
            zi.compress_type = zipfile.ZIP_DEFLATED
            zi.external_attr = 0o100644 << 16
            z.writestr(zi, (pasta_app / nome).read_bytes())
    os.replace(tmp, zip_path)


def conferir_zip(zip_path, preset):
    with zipfile.ZipFile(zip_path) as z:
        ruim = z.testzip()
        if ruim:
            raise Falha("O zip ficou corrompido em %s." % ruim)
        nomes = sorted(z.namelist())
        esperado = sorted([FOLDER + "/", FOLDER + "/" + APP_NAME, FOLDER + "/" + PDF_NAME, FOLDER + "/" + TXT_NAME])
        if nomes != esperado:
            raise Falha("O zip não tem exatamente os arquivos esperados: %s" % nomes)
        html = z.read(FOLDER + "/" + APP_NAME).decode("utf-8")
        m = PRESET_RE.search(html)
        if not m or json.loads(m.group(2)) != preset:
            raise Falha("O task-rec.html dentro do zip não tem o preset certo.")
        return nomes


def tamanho(n):
    return "%.1f MB" % (n / 1048576) if n >= 1048576 else "%d KB" % max(1, n // 1024)


# ------------------------------------------------------------------ principal
def main(argv=None):
    ap = argparse.ArgumentParser(description="Empacota o Task REC para um cliente (zip + guia em PDF + texto de instalação).")
    ap.add_argument("--cliente", required=True, help='Nome da empresa cliente, como a equipe conhece. Ex.: "Horizonte Contabilidade"')
    ap.add_argument("--html", help="Caminho do task-rec.html montado (padrão: ../../dist/task-rec.html a partir da skill)")
    ap.add_argument("--logo", help="Logo do cliente: PNG, JPG ou SVG (opcional)")
    ap.add_argument("--cor", help="Cor de destaque do cliente em #RRGGBB (opcional)")
    ap.add_argument("--versao", help="Versão do Task REC (padrão: a do app)")
    ap.add_argument("--contato", help="Contato de suporte da AIA para o guia (opcional; use só dados reais)")
    ap.add_argument("--saida", default="entregas", help='Pasta onde criar "Task REC - <Cliente>/" (padrão: ./entregas)')
    ap.add_argument("--previa", help="Pasta para salvar uma imagem PNG de cada página do guia (para conferir)")
    ap.add_argument("--navegador", help="Caminho do Edge/Chrome para gerar o PDF sem Node/Playwright (opcional)")
    ap.add_argument("--json", action="store_true", help="Imprime no fim um resumo em JSON")
    a = ap.parse_args(argv)

    try:
        cliente = limpar_cliente(a.cliente)
        cor = normalizar_cor(a.cor)
        contato = re.sub(r"[\x00-\x09\x0b-\x1f\x7f]", " ", (a.contato or "")).strip()[:300]
        app_path, html = ler_app(a.html)
        versao = (a.versao or detectar_versao(html)).strip()
        if not re.fullmatch(r"[0-9A-Za-z.\-+ ]{1,24}", versao):
            raise Falha("Versão inválida: %r" % versao)
        logo = ler_logo(a.logo)
        agora = dt.datetime.now(dt.timezone.utc).replace(microsecond=0)
        data_br = dt.datetime.now().strftime("%d/%m/%Y")
        preset = {"clientName": cliente, "logoDataUrl": logo, "accent": cor, "version": versao,
                  "packagedAt": agora.isoformat().replace("+00:00", "Z")}

        base_nome = nome_de_arquivo(cliente)
        saida = Path(a.saida).expanduser().resolve()
        destino = saida / ("Task REC - " + base_nome)
        pasta_app = destino / FOLDER
        zip_path = destino / ("Task REC - " + base_nome + ".zip")
        pdf_lado = destino / PDF_NAME

        info("Empacotando o Task REC para: %s" % cliente)
        info("  App de origem: %s" % app_path)
        destino.mkdir(parents=True, exist_ok=True)
        limpar_pasta_nossa(pasta_app)
        pasta_app.mkdir(exist_ok=True)

        # 1. app com o preset
        (pasta_app / APP_NAME).write_bytes(injetar_preset(html, preset).encode("utf-8"))
        # 2. texto de instalação
        prompt = montar_prompt(cliente, versao, data_br)
        gravar_txt_windows(pasta_app / TXT_NAME, prompt)
        # 3. guia em PDF
        dados = {"cliente": cliente, "zip": zip_path.name, "logo": logo, "cor": cor or "#E5121B",
                 "versao": versao, "data": data_br, "contato": contato, "prompt": prompt}
        with tempfile.TemporaryDirectory(prefix="taskrec-guia-") as tmp:
            guia = preparar_guia(tmp, dados)
            info("  Gerando o guia em PDF…")
            modo = gerar_pdf(guia, pasta_app / PDF_NAME, previa=a.previa, navegador=a.navegador)
        shutil.copyfile(pasta_app / PDF_NAME, pdf_lado)
        # 4. zip + conferência
        zipar(pasta_app, zip_path)
        nomes = conferir_zip(zip_path, preset)

        info("")
        info("Pronto! Arquivos em: %s" % destino)
        info("  %-42s %s" % (zip_path.name, tamanho(zip_path.stat().st_size)))
        info("  %-42s %s" % (pdf_lado.name, tamanho(pdf_lado.stat().st_size)))
        info("  Conteúdo do zip: " + ", ".join(n for n in nomes if not n.endswith("/")))
        info("  Preset: cliente=%s · logo=%s · cor=%s · versão=%s" % (cliente, "sim" if logo else "não", cor or "padrão", versao))
        if a.previa:
            info("  Prévia das páginas do guia: %s" % Path(a.previa).resolve())
        info("")
        info("Mensagem sugerida para mandar ao cliente (com o zip e o PDF):")
        info("  Olá! Segue o Task REC da %s. Abra o PDF \"COMO INSTALAR\" e siga os 6 passos — leva uns 10 minutos." % cliente)
        info("  Na hora de compartilhar com a equipe, escolha o acesso \"Pode usar\" (não \"Pode ver\"): senão os colegas não conseguem salvar nada.")
        if a.json:
            print(json.dumps({"ok": True, "pasta": str(destino), "zip": str(zip_path), "pdf": str(pdf_lado),
                              "pasta_app": str(pasta_app), "zip_conteudo": nomes, "pdf_gerado_com": modo,
                              "preset": {k: (v if k != "logoDataUrl" else ("(%d caracteres)" % len(v) if v else "")) for k, v in preset.items()}},
                             ensure_ascii=False))
        return 0
    except Falha as e:
        print("ERRO: %s" % e, file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
