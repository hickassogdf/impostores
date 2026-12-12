# Impostor do futebol (online)

Jogo do impostor com jogadores de futebol. Cada pessoa joga no próprio celular, entrando numa sala por um código de 4 letras.

## Rodar no seu PC
```bash
npm install
npm start        # http://localhost:3000
npm test         # simula uma partida com 4 jogadores (com o servidor rodando)
```

## Fotos
O jogo procura `<nome-do-jogador>.jpg/.png/.webp` em `public/fotos/` e também numa pasta `fotos` ao lado do projeto (ou no caminho da variável `FOTOS_DIR`). Sem foto, aparece a figurinha desenhada. Para publicar no Render com as fotos, copie-as para `public/fotos/`.

## Publicar de graça no Render
1. Suba esta pasta para um repositório no GitHub.
2. Entre em https://render.com com a conta do GitHub, clique em **New > Blueprint** e escolha o repositório. O `render.yaml` já configura tudo no plano free.
   (Ou **New > Web Service**: Build `npm install`, Start `npm start`, plano Free.)
3. Em 1 ou 2 minutos sai um link `https://impostor-futebol.onrender.com`. Mande pra galera.

No plano grátis o servidor dorme depois de 15 min sem uso. A primeira pessoa que abrir espera uns 30 a 60 s ele acordar. As salas ficam na memória, então somem se o servidor reiniciar.

## Estrutura
- `server.js`: Express + Socket.IO. Toda a lógica fica no servidor: ele sorteia o impostor e manda a carta só para cada jogador, então ninguém descobre o impostor pelo DevTools.
- `presets.js`: pares de jogadores `[maioria, impostor, dica, posição]`. Para adicionar presets fixos, é só editar este arquivo.
- `public/index.html`: o front inteiro (lobby, cartas, lousas, votação, placar).

## Regras
- Todos recebem o mesmo jogador, menos o impostor, que recebe um jogador parecido ou só uma dica.
- Cada jogador faz 1 pergunta por rodada. Todos respondem na lousa e as respostas aparecem juntas.
- Depois de 1 a 3 rodadas vem a votação secreta. Se pegarem o impostor, ele pode chutar o jogador verdadeiro.
- Pontos: o impostor ganha +2 se escapar e +1 se for pego mas acertar o jogador. Se ele errar, cada um dos outros ganha +1.
