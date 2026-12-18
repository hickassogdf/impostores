#!/usr/bin/env python3
"""
Impostor do Futebol - baixa as fotos dos jogadores da Wikipedia / Wikimedia Commons.

Uso:
    python baixar_fotos.py                 # baixa para public/fotos
    python baixar_fotos.py --saida outra/pasta
    python baixar_fotos.py --forcar        # baixa de novo mesmo se o arquivo já existe
    python baixar_fotos.py --so pedro hulk # baixa só esses arquivos (sem .jpg)

Sem dependências obrigatórias (só biblioteca padrão).
Se o Pillow estiver instalado (pip install pillow), as fotos são cortadas
em quadrado (foco no topo, onde fica o rosto) e redimensionadas para 512x512.

Ao final, gera:
  - creditos.csv   -> autor e licença de cada imagem (Commons exige atribuição)
  - revisao.html   -> grade com todas as fotos para conferir se veio o jogador certo
  - falhas.txt     -> jogadores que não foram encontrados
"""

import argparse
import csv
import html
import io
import json
import re
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

USER_AGENT = "ImpostorDoFutebol/1.0 (projeto pessoal; contato: henriquemazettiferraz@outlook.com)"
TAMANHO_THUMB = 800   # px pedidos à Wikipedia
TAMANHO_FINAL = 512   # px do quadrado final (se Pillow estiver instalado)
PAUSA = 0.5           # segundos entre requisições (educado com a API)

# arquivo -> termo de busca (nome completo ajuda a evitar homônimos)
# Se algum vier errado, troque o termo aqui ou coloque o título exato da página em TITULOS.
JOGADORES = {
    # Brasileirão
    "flaco-lopez": "José Manuel López Flaco Palmeiras",
    "ramon-sosa": "Ramón Sosa Paraguayan Palmeiras",
    "arrascaeta": "Giorgian de Arrascaeta",
    "de-la-cruz": "Nicolás de la Cruz Uruguayan",
    "pedro": "Pedro Guilherme Abreu dos Santos",
    "gabigol": "Gabriel Barbosa Gabigol",
    "hulk": "Hulk Givanildo Vieira de Souza",
    "paulinho": "Paulo Henrique Sampaio Filho Paulinho Atlético Mineiro",
    "yuri-alberto": "Yuri Alberto Corinthians",
    "memphis-depay": "Memphis Depay",
    "vegetti": "Pablo Vegetti",
    "german-cano": "Germán Cano Fluminense",
    "estevao": "Estêvão Willian Palmeiras",
    "endrick": "Endrick Felipe",
    "raphael-veiga": "Raphael Veiga",
    "gustavo-scarpa": "Gustavo Scarpa",
    "lucas-moura": "Lucas Moura",
    "oscar": "Oscar dos Santos Emboaba Júnior",
    "calleri": "Jonathan Calleri",
    "luciano": "Luciano da Rocha Neves",
    "bruno-henrique": "Bruno Henrique Pinto Flamengo",
    "everton-cebolinha": "Everton Sousa Soares Cebolinha",
    "weverton": "Weverton Pereira da Silva goalkeeper",
    "hugo-souza": "Hugo Souza goalkeeper Corinthians",
    "dudu": "Eduardo Pereira Rodrigues Dudu Palmeiras",
    "rony": "Ronielson da Silva Barbosa Rony",
    "kaio-jorge": "Kaio Jorge Pinto Ramos",
    "vitor-roque": "Vitor Roque",
    "gerson": "Gerson Santos da Silva Flamengo",
    "everton-ribeiro": "Everton Ribeiro",
    "alan-patrick": "Alan Patrick Lourenço Internacional",
    "thiago-galhardo": "Thiago Galhardo",
    # Craques mundiais
    "mbappe": "Kylian Mbappé",
    "vinicius-jr": "Vinícius Júnior",
    "messi": "Lionel Messi",
    "di-maria": "Ángel Di María",
    "cristiano-ronaldo": "Cristiano Ronaldo",
    "ibrahimovic": "Zlatan Ibrahimović",
    "haaland": "Erling Haaland",
    "lewandowski": "Robert Lewandowski",
    "harry-kane": "Harry Kane",
    "benzema": "Karim Benzema",
    "salah": "Mohamed Salah",
    "mane": "Sadio Mané",
    "modric": "Luka Modrić",
    "kroos": "Toni Kroos",
    "de-bruyne": "Kevin De Bruyne",
    "bruno-fernandes": "Bruno Fernandes Portuguese",
    "lamine-yamal": "Lamine Yamal",
    "raphinha": "Raphinha Barcelona",
    "bellingham": "Jude Bellingham",
    "pedri": "Pedri González",
    "rodri": "Rodrigo Hernández Cascante Rodri",
    "casemiro": "Casemiro",
    "van-dijk": "Virgil van Dijk",
    "ruben-dias": "Rúben Dias",
    "alisson": "Alisson Becker",
    "courtois": "Thibaut Courtois",
    "neymar": "Neymar",
    "ronaldinho": "Ronaldinho",
    "saka": "Bukayo Saka",
    "foden": "Phil Foden",
    "kvaratskhelia": "Khvicha Kvaratskhelia",
    "dembele": "Ousmane Dembélé",
    # Lendas
    "pele": "Pelé",
    "garrincha": "Garrincha",
    "ronaldo-fenomeno": "Ronaldo Nazário",
    "romario": "Romário",
    "zidane": "Zinedine Zidane",
    "platini": "Michel Platini",
    "maradona": "Diego Maradona",
    "riquelme": "Juan Román Riquelme",
    "kaka": "Kaká",
    "rivaldo": "Rivaldo",
    "cafu": "Cafu",
    "roberto-carlos": "Roberto Carlos da Silva Rocha",
    "zico": "Zico",
    "socrates": "Sócrates Brasileiro",
    "beckham": "David Beckham",
    "figo": "Luís Figo",
    "thierry-henry": "Thierry Henry",
    "shevchenko": "Andriy Shevchenko",
    "buffon": "Gianluigi Buffon",
    "casillas": "Iker Casillas",
    "adriano-imperador": "Adriano Leite Ribeiro",
    "fred": "Frederico Chaves Guedes Fred",
    "marcelo": "Marcelo Vieira da Silva Júnior",
    "filipe-luis": "Filipe Luís",
    "rogerio-ceni": "Rogério Ceni",
    "marcos": "Marcos Roberto Silveira Reis goalkeeper",
    "iniesta": "Andrés Iniesta",
    "xavi": "Xavi Hernández",
}

# Títulos exatos de página (opcional). Quando preenchido, pula a busca.
# Ex.: "pedro": ("en", "Pedro (footballer, born 1997)")
TITULOS = {
    "hulk": ("en", "Hulk (footballer)"),
    "pedro": ("en", "Pedro (footballer, born 1997)"),
    "oscar": ("en", "Oscar (footballer, born 1991)"),
    "fred": ("en", "Fred (footballer, born 1983)"),
    "marcos": ("en", "Marcos (footballer, born 1973)"),
    "marcelo": ("en", "Marcelo (footballer, born 1988)"),
}

IDIOMAS = ["en", "pt"]  # ordem de tentativa


def get_json(url, params):
    query = urllib.parse.urlencode(params)
    req = urllib.request.Request(f"{url}?{query}", headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)


def baixar_bytes(url):
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read()


def api(lang):
    return f"https://{lang}.wikipedia.org/w/api.php"


def paginas_com_imagem(lang, data):
    paginas = (data.get("query") or {}).get("pages") or {}
    paginas = sorted(paginas.values(), key=lambda p: p.get("index", 0))
    return [p for p in paginas if "thumbnail" in p and "pageimage" in p]


def por_titulo(lang, titulo):
    data = get_json(api(lang), {
        "action": "query", "format": "json", "redirects": 1,
        "titles": titulo, "prop": "pageimages",
        "piprop": "thumbnail|name", "pithumbsize": TAMANHO_THUMB,
    })
    achadas = paginas_com_imagem(lang, data)
    return achadas[0] if achadas else None


def por_busca(lang, termo):
    complemento = "footballer" if lang == "en" else "futebolista"
    data = get_json(api(lang), {
        "action": "query", "format": "json",
        "generator": "search", "gsrsearch": f"{termo} {complemento}",
        "gsrlimit": 5, "gsrnamespace": 0,
        "prop": "pageimages", "piprop": "thumbnail|name",
        "pithumbsize": TAMANHO_THUMB,
    })
    achadas = paginas_com_imagem(lang, data)
    return achadas[0] if achadas else None


def creditos(lang, nome_arquivo):
    """Autor e licença da imagem (Commons)."""
    try:
        data = get_json(api(lang), {
            "action": "query", "format": "json",
            "titles": f"File:{nome_arquivo}", "prop": "imageinfo",
            "iiprop": "extmetadata|url",
        })
        pagina = next(iter(data["query"]["pages"].values()))
        info = pagina["imageinfo"][0]
        meta = info.get("extmetadata", {})
        limpar = lambda s: re.sub(r"<[^>]+>", "", s or "").strip()
        return {
            "autor": limpar(meta.get("Artist", {}).get("value")),
            "licenca": limpar(meta.get("LicenseShortName", {}).get("value")),
            "pagina_arquivo": info.get("descriptionurl", ""),
        }
    except Exception:
        return {"autor": "", "licenca": "", "pagina_arquivo": ""}


def processar_imagem(conteudo):
    """Corta em quadrado e redimensiona, se Pillow existir. Sempre devolve JPEG."""
    try:
        from PIL import Image
    except ImportError:
        return conteudo, False
    img = Image.open(io.BytesIO(conteudo)).convert("RGB")
    w, h = img.size
    lado = min(w, h)
    esquerda = (w - lado) // 2
    topo = 0 if h > w else (h - lado) // 2   # retrato: mantém o topo (rosto)
    img = img.crop((esquerda, topo, esquerda + lado, topo + lado))
    img = img.resize((TAMANHO_FINAL, TAMANHO_FINAL), Image.LANCZOS)
    saida = io.BytesIO()
    img.save(saida, "JPEG", quality=88)
    return saida.getvalue(), True


def encontrar(chave, termo):
    if chave in TITULOS:
        lang, titulo = TITULOS[chave]
        pagina = por_titulo(lang, titulo)
        if pagina:
            return lang, pagina
    for lang in IDIOMAS:
        pagina = por_busca(lang, termo)
        time.sleep(PAUSA)
        if pagina:
            return lang, pagina
    return None, None


def gerar_revisao(pasta, linhas):
    cards = "\n".join(
        f'<figure><img src="{html.escape(l["arquivo"])}" loading="lazy">'
        f'<figcaption><b>{html.escape(l["arquivo"])}</b><br>'
        f'{html.escape(l["pagina_wikipedia"])}</figcaption></figure>'
        for l in linhas
    )
    (pasta / "revisao.html").write_text(f"""<!DOCTYPE html>
<html lang="pt-br"><meta charset="utf-8"><title>Revisão das fotos</title>
<style>
body{{font-family:system-ui,sans-serif;background:#111;color:#eee;margin:20px}}
.grid{{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:12px}}
figure{{margin:0;background:#222;border-radius:8px;overflow:hidden}}
img{{width:100%;aspect-ratio:1;object-fit:cover;display:block}}
figcaption{{padding:6px 8px;font-size:12px;color:#bbb}}
b{{color:#fff}}
</style>
<h1>Revisão das fotos ({len(linhas)})</h1>
<div class="grid">{cards}</div></html>""", encoding="utf-8")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--saida", default="public/fotos")
    ap.add_argument("--forcar", action="store_true")
    ap.add_argument("--so", nargs="*", help="só estes arquivos (sem .jpg)")
    args = ap.parse_args()

    pasta = Path(args.saida)
    pasta.mkdir(parents=True, exist_ok=True)

    alvo = {k: v for k, v in JOGADORES.items() if not args.so or k in args.so}
    credito_csv = pasta / "creditos.csv"
    linhas_antigas = {}
    if credito_csv.exists():
        with credito_csv.open(encoding="utf-8") as f:
            linhas_antigas = {l["arquivo"]: l for l in csv.DictReader(f)}

    falhas, pillow_ok = [], None
    total = len(alvo)
    for i, (chave, termo) in enumerate(alvo.items(), 1):
        arquivo = f"{chave}.jpg"
        destino = pasta / arquivo
        prefixo = f"[{i:02d}/{total}] {arquivo:<24}"

        if destino.exists() and not args.forcar:
            print(f"{prefixo} já existe, pulando")
            continue

        try:
            lang, pagina = encontrar(chave, termo)
            if not pagina:
                print(f"{prefixo} NÃO ENCONTRADO")
                falhas.append(f"{arquivo}\t{termo}")
                continue

            conteudo = baixar_bytes(pagina["thumbnail"]["source"])
            conteudo, pillow_ok = processar_imagem(conteudo)
            destino.write_bytes(conteudo)

            cred = creditos(lang, pagina["pageimage"])
            linhas_antigas[arquivo] = {
                "arquivo": arquivo,
                "pagina_wikipedia": f"{lang}: {pagina['title']}",
                **cred,
            }
            print(f"{prefixo} ok  <- {lang}: {pagina['title']}")
        except Exception as e:
            print(f"{prefixo} ERRO: {e}")
            falhas.append(f"{arquivo}\t{termo}\t{e}")
        time.sleep(PAUSA)

    linhas = sorted(linhas_antigas.values(), key=lambda l: l["arquivo"])
    with credito_csv.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=["arquivo", "pagina_wikipedia", "autor", "licenca", "pagina_arquivo"])
        w.writeheader()
        w.writerows(linhas)

    gerar_revisao(pasta, [l for l in linhas if (pasta / l["arquivo"]).exists()])

    falhas_txt = pasta / "falhas.txt"
    if falhas:
        falhas_txt.write_text("\n".join(falhas) + "\n", encoding="utf-8")
    elif falhas_txt.exists():
        falhas_txt.unlink()

    print("\n---")
    print(f"Fotos na pasta: {sum(1 for k in JOGADORES if (pasta / f'{k}.jpg').exists())}/{len(JOGADORES)}")
    if pillow_ok is False:
        print("Dica: 'pip install pillow' para cortar as fotos em quadrado 512x512.")
    if falhas:
        print(f"{len(falhas)} falha(s) em {falhas_txt}. Ajuste o termo em JOGADORES ou use TITULOS.")
    print(f"Confira se são os jogadores certos abrindo {pasta / 'revisao.html'}")


if __name__ == "__main__":
    sys.exit(main())
