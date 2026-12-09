# Bracord

Aplicativo de desktop para **chamadas de voz, câmera, compartilhamento de tela com áudio e chat entre duas pessoas**, com servidor próprio. Funciona em **Windows 10/11** e **Linux** (testado com Arch Linux e KDE Plasma em **Wayland**).

Não é um produto: foi feito para uso próprio, entre amigos, rodando em um servidor caseiro acessado por uma rede privada (Tailscale).

## Por que este projeto existe

O objetivo é resolver um problema bem específico: **transmitir a tela com o áudio do sistema entre Windows e Linux, nos dois sentidos**, sem dor de cabeça.

Muitos aplicativos de chamada têm dificuldade, ou simplesmente não suportam, compartilhar tela com áudio em sessões **Wayland**. Em vez de depender deles, o Bracord usa o Electron (Chromium), que já sabe capturar a tela no Wayland por meio do **PipeWire** e do `xdg-desktop-portal`, e entrega o vídeo e o áudio por **WebRTC**.

Como é só para dois usuários (uma pessoa liga para outra), o projeto é pequeno de propósito: sem grupos, sem servidores de mídia, sem frameworks de interface.

## Funcionalidades

- Cadastro com **código de convite** e login (JWT)
- Lista de usuários com status online
- **Chamada de voz** 1 a 1 (WebRTC), com botão de mutar
- **Compartilhamento de tela com áudio do sistema**
  - Linux/Wayland: seletor nativo do portal (KDE)
  - Windows: seletor próprio, com telas e janelas
- **Câmera**, sobreposta no canto da transmissão
- Tela cheia do palco de chamada
- **Chat** em tempo real (Socket.IO) com histórico salvo em SQLite e contador de mensagens não lidas

## Stack

| Parte | Tecnologias |
|---|---|
| App (cliente) | Electron, HTML/CSS/JS puro (sem framework), `socket.io-client`, WebRTC (Chromium) |
| Servidor | Node.js 22, Express 4, Socket.IO 4, SQLite embutido (`node:sqlite`), `bcryptjs`, `jsonwebtoken` |
| Empacotamento | electron-builder (AppImage no Linux, NSIS no Windows) |
| Implantação | Docker / Docker Compose |
| Rede | Tailscale (conexão direta entre os dois computadores) |

Escolhas que valem registrar:

- **SQLite embutido do Node** e **`bcryptjs`** (JavaScript puro): nenhum módulo nativo para compilar, o que simplifica a imagem Docker.
- **WebRTC peer-to-peer**: o servidor só faz a *sinalização* (convite, aceitar, trocar ofertas e candidatos ICE). A mídia vai direto entre os dois computadores.
- **Sem TURN**: dentro do Tailscale os dois se alcançam pelo IP da rede privada. Há um STUN público do Google apenas como reserva.

## Como funciona

```
 App A (Electron)                                   App B (Electron)
      |   login / usuários / histórico (HTTP)            |
      |------------------+--------------------------------|
      |                  v                                |
      |        Servidor (Node + Express + Socket.IO)       |
      |        SQLite: usuários e mensagens                |
      |<------------- sinalização e chat (WebSocket) ----->|
      |                                                    |
      |<========= voz, câmera e tela (WebRTC P2P) =======>|
```

## Estrutura do repositório

```
bracord/
├── main.js          # processo principal do Electron (janela, flags do Wayland, seletor de tela)
├── preload.js       # ponte segura para o seletor de tela
├── index.html       # interface principal
├── picker.html      # seletor de tela/janela (Windows)
├── style.css
├── app.js           # login, lista de usuários, chat, Socket.IO
├── call.js          # chamada, câmera, compartilhamento (WebRTC)
├── package.json     # app + configuração do electron-builder
└── server/
    ├── server.js    # API HTTP e Socket.IO
    ├── db.js        # SQLite
    ├── Dockerfile
    ├── docker-compose.yml
    └── package.json
```

## Servidor

### Variáveis de ambiente

Crie `server/.env` (este arquivo **não** vai para o Git):

```env
PORT=3000
JWT_SECRET=um-texto-longo-e-aleatorio
INVITE_CODE=o-codigo-que-voce-vai-passar-aos-amigos
```

Para gerar um segredo forte:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

Quem não tiver o `INVITE_CODE` não consegue criar conta.

### Com Docker (recomendado)

`server/docker-compose.yml`:

```yaml
services:
  bracord:
    build: .
    restart: unless-stopped
    ports:
      - "3000:3000"
    env_file: .env
    volumes:
      - ./data:/app/data
```

Subir:

```bash
cd server
docker compose up -d --build
docker compose logs -f
```

Pontos importantes:

- O banco fica em `server/data/` (volume), então **sobrevive** a recriações do container. Faça backup dessa pasta.
- Se a porta 3000 já estiver em uso no servidor, mude só o lado esquerdo do mapeamento (ex.: `"8181:3000"`) e use essa porta no app.
- Em um NAS ou sistema como o ZimaOS, copie a pasta `server/` para lá e rode o mesmo Compose.
- Depois de atualizar o código, rode `docker compose up -d --build` de novo.

### Sem Docker

Requer Node.js 22 ou superior (por causa do `node:sqlite`):

```bash
cd server
npm install
npm start
```

O Node pode mostrar um aviso de recurso experimental do SQLite. É esperado.

### API (resumo)

| Método | Rota | Descrição |
|---|---|---|
| POST | `/api/register` | Cria conta (exige `invite`) |
| POST | `/api/login` | Autentica e devolve o token |
| GET | `/api/users` | Lista os outros usuários |
| GET | `/api/messages/:peer` | Últimas 100 mensagens da conversa |

Eventos Socket.IO: `presence`, `call:invite`, `call:accept`, `call:signal`, `call:end`, `chat:send`, `chat:message`.

## Aplicativo

### Rodando em desenvolvimento

```bash
npm install
npm start
```

Na tela de login, informe o servidor (ex.: `http://100.x.x.x:3000`, o IP do Tailscale do servidor).

Para testar os dois lados no mesmo computador, abra uma segunda instância com outro perfil, para que as sessões não se misturem:

```bash
npx electron . --user-data-dir=/tmp/bracord-segundo-usuario
```

Use fones, senão o som das caixas volta para o microfone.

### Requisitos no Linux (Wayland)

Para compartilhar tela e áudio no Wayland é preciso ter o PipeWire e o portal do seu ambiente:

```bash
# Arch (KDE)
sudo pacman -S xdg-desktop-portal xdg-desktop-portal-kde pipewire pipewire-pulse wireplumber
```

Em outros ambientes, instale o portal correspondente (`-gnome`, `-wlr`, `-hyprland`...). O `main.js` já ativa as flags necessárias (`WebRTCPipeWireCapturer` e `ozone-platform-hint=auto`).

## Build do aplicativo

A configuração do electron-builder fica na chave `build` do `package.json`.

### Linux (AppImage)

```bash
npm install
npm run dist:linux
```

Saída: `dist/Bracord-<versão>.AppImage`.

```bash
chmod +x dist/Bracord-*.AppImage
./dist/Bracord-*.AppImage
```

Se o AppImage reclamar de FUSE, instale o `fuse2` (Arch) ou o pacote equivalente da sua distribuição.

### Windows (instalador .exe)

Gere no próprio Windows, com Node.js instalado:

```bash
npm install
npm run dist:win
```

Saída: `dist/Bracord Setup <versão>.exe`. Como o instalador não é assinado, o SmartScreen mostra um aviso (use "Mais informações" e depois "Executar assim mesmo").

O script `dist:win` define uma versão mais nova do Electron (via `--config.electronVersion`) para o Windows, porque o recurso de excluir o áudio do próprio app da captura (veja "Limitações") depende de um Chromium mais recente. O Linux continua usando a versão do Electron declarada em `devDependencies`.

### Versões e releases

```bash
npm version patch          # 0.1.0 -> 0.1.1, cria commit e tag
git push --follow-tags
```

Depois, crie um *Release* no GitHub a partir da tag e anexe o `.AppImage` e o `.exe`.

## Segurança

Este projeto é voltado a uso privado. Antes de expor fora de uma rede confiável, considere:

- O tráfego entre app e servidor é **HTTP**, sem TLS. Dentro do Tailscale já vai criptografado. **Não** exponha a porta do servidor diretamente à internet.
- O CORS está aberto (`*`) para o app em `file://` funcionar.
- Não há limite de tentativas de login.
- O `JWT_SECRET` e o `INVITE_CODE` nunca devem ir para o repositório (o `.gitignore` já ignora `.env` e `server/data/`).

## Limitações conhecidas

- **Só chamadas 1 a 1**, sem grupos.
- **Eco no áudio da tela**: o áudio do sistema capturado inclui a voz do outro lado da chamada, que volta para ele. Fones não resolvem, porque a captura é digital. Hoje a saída é desmarcar "Áudio da tela" quando necessário.
  - **Windows**: o app pede ao Chromium para excluir o próprio áudio da captura (`restrictOwnAudio`). Isso exige um Electron recente e pode não funcionar no Windows 10.
  - **Linux**: não há solução pronta.
- No Windows, o áudio capturado é sempre o do **sistema inteiro**, mesmo ao compartilhar só uma janela.
- O contador de mensagens não lidas vale só enquanto o app está aberto, e o histórico mostra as últimas 100 mensagens.
- Os instaladores não são assinados.
- Testado principalmente com KDE Plasma/Wayland no Linux. Outros ambientes podem se comportar diferente.

## Ideias para melhorar

- **Eco no Linux**: capturar só o áudio de aplicativos escolhidos (por exemplo, com um sink virtual do PipeWire), deixando o Bracord de fora.
- **Eco no Windows**: validar e refinar a exclusão do áudio próprio, com alternativa para o Windows 10.
- **Releases automáticos** com GitHub Actions: ao subir uma tag, gerar o AppImage e o `.exe` em servidores Linux e Windows e anexar ao release.
- **Atualização automática** do app (por exemplo, com `electron-updater`).
- **HTTPS** (proxy reverso) e **limite de tentativas** de login.
- **Servidor TURN** opcional, para uso fora do Tailscale.
- Notificações do sistema e som para mensagens e chamadas, e contador de não lidas persistente.
- Envio de imagens e arquivos no chat, e "carregar mais" no histórico.
- Controles de qualidade do compartilhamento (resolução, FPS, bitrate), escolha de codec (VP9, H.264) e escolha de microfone e saída de áudio.
- Reconexão automática da chamada (reinício de ICE) quando a rede oscilar.
- Outros formatos de pacote (`deb`, `rpm`, Flatpak) e instalador assinado no Windows.
- Testes automatizados para o servidor.

## Contribuindo

Contribuições são bem-vindas, de qualquer tamanho: correção de erro, melhoria de documentação, teste em outro ambiente ou uma das ideias acima.

1. Abra uma **issue** descrevendo o problema ou a ideia (se for erro, informe sistema, versão do app e passos para reproduzir).
2. Faça um **fork** e crie um branch (`git checkout -b minha-melhoria`).
3. Faça suas alterações e teste manualmente: chamada, câmera, compartilhamento de tela com áudio e chat, de preferência entre duas máquinas.
4. Faça commits pequenos, com mensagens claras.
5. Abra um **Pull Request** explicando o que mudou e como testou.

Para manter o projeto simples, a preferência é por JavaScript puro e poucas dependências. Antes de adicionar uma biblioteca, vale abrir uma issue para conversar.

Relatos de teste em **outros ambientes** (GNOME, Hyprland, Sway, Fedora, Windows 10 e 11) são muito úteis: nesse caso, diga o que funcionou e o que não funcionou.


