# Play+ — Sinalização digital para TV Box

Painel na nuvem para enviar vídeos, montar playlists e controlar TV Box Android, e um app (APK)
que só reproduz o que a nuvem mandar. O app não tem menus: toda a operação é feita pelo painel.

| Pasta | Conteúdo |
|---|---|
| `server/` | API (Node 22 + Fastify + PostgreSQL), conversão de vídeo (ffmpeg), protocolo dos aparelhos |
| `web/` | Painel (React + Vite), servido pela própria API |
| `android/` | App do TV Box (Kotlin, ExoPlayer/Media3), minSdk 21 (Android 5.0+) |
| `deploy/` | Atualização automática pelo GitHub, HTTPS (Caddy) e backup |
| `.github/workflows/` | CI: valida a nuvem e gera o APK assinado |

---

## 1. Rodar localmente (Docker)

Pré-requisito: Docker Desktop.

```powershell
copy .env.example .env      # depois edite as senhas do .env
docker compose up -d --build
```

Abra **http://localhost:8080** e entre com `INITIAL_ADMIN_EMAIL` / `INITIAL_ADMIN_PASSWORD` do `.env`.
No primeiro login o sistema exige a troca da senha. Não há regra de tamanho nem de composição para senhas.
Ao criar um usuário ou redefinir a senha dele, o administrador escolhe se a troca no primeiro acesso é obrigatória.

- O banco (PostgreSQL 16) e os vídeos ficam nos volumes `playplus_pgdata` e `playplus_appdata`.
  `docker compose down` **não** apaga dados; `docker compose down -v` apaga tudo.
- O banco não é exposto para fora do Docker. Só a porta `APP_PORT` (8080) é publicada.
- Logs: `docker compose logs -f app`.

## 2. Usando o painel

1. **Vídeos**: arraste os arquivos. O envio é feito em partes e continua de onde parou se a conexão cair.
   Depois do envio, o servidor analisa cada vídeo:
   - se ele já é compatível com TV Box (H.264 + AAC, até Full HD), é só reempacotado, sem perder qualidade;
   - se não, é convertido (H.264 High, CRF 20, até 1920 px, sem aumentar vídeos pequenos).
2. **Playlists**: monte a ordem arrastando, duplique e atribua a grupos ou aparelhos.
3. **Grupos**: conjuntos de aparelhos com uma playlist. Um grupo pode ficar pronto e ser reutilizado a qualquer momento.
   O botão **Comandos** de cada grupo envia o mesmo comando para todos os aparelhos aprovados do grupo: sincronizar,
   reiniciar reprodução, identificar, reiniciar app/aparelho, limpar cache e abrir configurações. Quem estiver
   offline executa quando voltar. Migrar de servidor e desvincular ficam só no aparelho individual, por segurança.
4. **Dispositivos**: aprove aparelhos pelo código mostrado na TV, renomeie, veja MAC, IP, RAM, CPU, temperatura,
   armazenamento, o que está tocando e o andamento do download. Também envia comandos: sincronizar, recarregar,
   identificar (mostra o nome na tela), reiniciar o app/aparelho, limpar cache, migrar de servidor e desparear.
   O modo quiosque de cada aparelho liga e desliga por um interruptor (só administradores).
   A janela do aparelho é dividida em Identificação, Conteúdo, Hardware e Comandos, e cabe inteira na tela
   a partir de 1024 × 768, sem barra de rolagem.

**Prioridade:** a playlist definida no próprio aparelho vence a do grupo. Se o aparelho não tiver playlist
própria, ele toca a do grupo.

**Perfis:**

| Perfil | Pode |
|---|---|
| Editor | vídeos, playlists, grupos, atribuições; renomear aparelhos; comandos simples (sincronizar, recarregar, identificar), também por grupo |
| Administrador | tudo acima e mais: usuários, aprovar/remover aparelhos, comandos avançados, atualizações do app, auditoria |

## 3. App do TV Box (APK)

### Gerar o APK

```powershell
cd android
.\gradlew.bat assembleRelease -Pplayplus.serverUrl=http://IP-DO-SERVIDOR:8080
# resultado: android\app\build\outputs\apk\release\app-release.apk
```

- Sem `-Pplayplus.serverUrl`, o app pede o endereço do servidor na primeira vez que abre.
- A assinatura usa `android/keystore.properties` + `android/playplus-release.jks`, que já foram gerados nesta máquina
  (veja `keystore.properties.example`).
- Em produção com HTTPS, use também `-Pplayplus.allowCleartext=false`.

> ⚠️ **Faça backup de `android/playplus-release.jks` e `android/keystore.properties`** em local seguro.
> Sem essa chave não é possível atualizar os TV Box já instalados (o Android recusa um APK com outra assinatura).
> Os dois arquivos estão no `.gitignore` e nunca vão para o GitHub.

### Publicar atualizações do app

No painel, abra **Atualizações do app** e envie o APK com `versionCode` maior.
Os aparelhos baixam, conferem o SHA-256 e instalam sozinhos.
O APK mais recente também fica disponível em `http://SERVIDOR:8080/apk`, para a primeira instalação.

### Instalar em um TV Box

1. Instale o APK (pendrive, navegador em `http://SERVIDOR:8080/apk` ou `adb install playplus.apk`).
2. **Recomendado — Device Owner.** O aparelho não pode ter nenhuma conta Google cadastrada; se tiver, restaure
   de fábrica antes. Com o TV Box em modo de depuração USB/rede, rode:
   ```
   adb connect IP-DO-TVBOX:5555
   adb shell dpm set-device-owner com.playplus.player/.system.AdminReceiver
   ```
   Com isso o app vira quiosque:
   - o controle remoto não sai do app (HOME, voltar e barra bloqueados);
   - inicia sozinho no boot;
   - aceita "reiniciar aparelho" pelo painel;
   - atualiza sem confirmação;
   - informa o MAC real (no Android 10+ esse dado só é liberado para Device Owner).

   O bloqueio pode ser desligado e religado pelo painel, a qualquer momento: abra o aparelho e use o interruptor
   **Modo quiosque**. Desligado, HOME, VOLTAR e as configurações do Android voltam a funcionar, para manutenção.
   O app continua Device Owner, então reiniciar, atualizar e ler o MAC seguem funcionando.
3. **Sem Device Owner** (funciona, com menos controle): escolha o Play+ como tela inicial (launcher)
   quando o Android perguntar. No Android 10+, permita também "sobrepor a outros apps",
   para o app conseguir se reabrir sozinho.
4. **Endereço do servidor: automático.** Ao abrir, o app procura o Play+ na rede local: primeiro na faixa
   do próprio aparelho (ex.: 172.20.102.x) e depois nas vizinhas (172.20.101.x, 172.20.103.x… até 10 para
   cada lado). Leva poucos segundos. Se não achar, tenta de novo a cada 20 s; digitar o endereço é opcional.
   Se o servidor mudar de IP, o app percebe pelas falhas de conexão e procura de novo sozinho.
   Requisito: o roteador precisa deixar as faixas conversarem entre si na porta 8080.
5. A TV mostra um **código de pareamento**. No painel, abra **Dispositivos → Adicionar por código** e escolha
   o nome, o grupo e/ou a playlist.

### Como o app protege o TV Box

- **Sincronização inteligente.** Cada vídeo é guardado pelo seu SHA-256 e nunca é baixado duas vezes,
  mesmo se aparecer em outra playlist ou se uma playlist antiga voltar. Vídeos antigos só são apagados
  (os usados há mais tempo primeiro) quando o espaço fica baixo. O app sempre deixa livre pelo menos
  400 MB ou 8% do armazenamento.
- **Downloads seguros.** Os downloads continuam de onde pararam e são conferidos pelo hash antes de usar.
  Enquanto um vídeo toca, ficam limitados a cerca de 6 MB/s para não travar a reprodução.
- **Troca de playlist sem tela preta.** A playlist nova só entra quando estiver toda baixada.
- **Sem internet**, o app continua tocando o que já tem.
- **Tela de sincronização.** Enquanto conecta ou baixa conteúdo sem nada para tocar, a TV mostra o logo se
  desenhando (acompanha o progresso do download). Se algo falhar, o logo fica cinza e uma faixa explica o motivo:
  sem rede, erro de rede (DNS, servidor recusou, tempo esgotado, conexão caiu), erro de segurança (HTTPS),
  erro no servidor, falta de espaço ou arquivo corrompido. O app tenta de novo sozinho. Com vídeo tocando, o erro
  não cobre a tela: ele aparece no painel, em "Último erro".
- **Recuperação automática.**
  - Um vídeo com defeito é pulado.
  - Se o player congelar, um vigia (watchdog) o recria.
  - Se o app travar, ele reinicia sozinho, e espera 60 s antes de reiniciar se travar várias vezes seguidas.
- **Comunicação.** Heartbeat a cada 30 s, mais um canal WebSocket para os comandos do painel chegarem na hora.

## 4. Emulador (testar sem TV Box)

Já existe um emulador configurado como TV Box: AVD `PlayPlus_TVBox`, 1920×1080 paisagem, 2 GB de RAM, controle direcional.
Para abri-lo, instalar o APK mais recente e iniciar o player:

```powershell
powershell -ExecutionPolicy Bypass -File android\emulador.ps1
```

- Dentro do emulador, o seu computador é **`http://10.0.2.2:8080`**.
- O script deixa o app como Device Owner, igual ao recomendado para os TV Box.
- Para recomeçar do zero (volta à tela de configuração): feche o emulador e rode o script com `-Wipe`.
- O emulador usa uma imagem de tablet Android 15 configurada como TV. Uma faixa clara pode aparecer no topo:
  é um elemento do próprio emulador e não existe nos TV Box.

## 5. GitHub e atualização automática

### Subir o código

```powershell
git init -b main
git add .
git commit -m "Play+ inicial"
git remote add origin https://github.com/SEU-USUARIO/playplus.git
git push -u origin main
```

O `.gitignore` já exclui `.env`, a keystore, `node_modules`, builds e dados.

### CI (GitHub Actions)

A cada push, o CI:
- compila a API e o painel;
- roda `npm audit` (falha se houver vulnerabilidade alta);
- gera a imagem Docker;
- gera o APK assinado como artefato. O `versionCode` é o número da execução, então ele sempre cresce.

Configure em *Settings → Secrets and variables → Actions*:

| Tipo | Nome | Valor |
|---|---|---|
| Secret | `ANDROID_KEYSTORE_BASE64` | `[Convert]::ToBase64String([IO.File]::ReadAllBytes("android\playplus-release.jks"))` |
| Secret | `ANDROID_KEYSTORE_PASSWORD` | `storePassword` do `keystore.properties` |
| Secret | `ANDROID_KEY_ALIAS` | `playplus` |
| Secret | `ANDROID_KEY_PASSWORD` | `keyPassword` do `keystore.properties` |
| Variable | `PLAYPLUS_SERVER_URL` | ex.: `https://play.suaempresa.com.br` (opcional) |

### VM Linux com Docker (produção)

```bash
sudo apt install -y git docker.io docker-compose-v2   # ou o Docker oficial
sudo git clone https://github.com/SEU-USUARIO/playplus.git /opt/playplus && cd /opt/playplus
sudo cp .env.example .env && sudo nano .env            # senhas fortes: openssl rand -base64 32
sudo docker compose up -d --build
sudo bash deploy/install-auto-update.sh main           # verifica o GitHub a cada 2 minutos
```

A cada commit novo no branch, a VM:
1. baixa o código;
2. reconstrói a imagem;
3. reinicia o app;
4. confere a saúde em `/api/health`.

Se o build falhar ou o app não ficar saudável em 2 minutos, ela volta sozinha para a versão anterior.
Banco e vídeos não são afetados.
Acompanhe com `journalctl -u playplus-update -f`.
Repositório privado: configure uma *deploy key* (somente leitura) para o `git fetch`.

**HTTPS** (domínio apontando para a VM, portas 80 e 443 abertas):

```env
DOMAIN=play.suaempresa.com.br
COOKIE_SECURE=true
TRUST_PROXY=true
```

```bash
sudo docker compose --profile https up -d --build
```

O Caddy emite o certificado sozinho. Feche a porta 8080 no firewall da VM, deixando só 80 e 443.

**Windows (local):** `deploy\auto-update.ps1` faz o mesmo. O comando para agendá-lo está no topo do arquivo.

### Backup

```bash
bash deploy/backup.sh               # banco (pg_dump), mantém os 14 últimos em backups/
bash deploy/backup.sh --with-media  # banco + vídeos
```

Para backup diário, use o cron sugerido no topo do script.

## 6. Segurança e desempenho (resumo da revisão)

**Painel e API**
- **Senhas e login.**
  - Senhas guardadas com scrypt.
  - Sessão em cookie `HttpOnly` + `SameSite=Strict` (+ `Secure` com HTTPS), com expiração por inatividade (12 h) e limite de 7 dias.
  - Bloqueio de 15 min após 5 senhas erradas, mais limite de tentativas por IP.
  - Troca de senha no primeiro acesso (obrigatória para o admin inicial; opcional para os usuários criados no painel).
- **Ataques pelo navegador.** Proteção contra CSRF (conferência de Origin/Referer), cabeçalhos de segurança
  (CSP, e HSTS quando há HTTPS), validação de toda entrada (zod) e SQL sempre parametrizado.
- **Permissões.** Perfis admin/editor verificados no servidor. Não é possível remover ou rebaixar o último administrador.
  Toda ação fica no log de auditoria.
- **Aparelhos.**
  - Cada aparelho tem um token próprio; o servidor guarda só o hash dele.
  - Só aparelhos aprovados recebem conteúdo, e cada um só baixa os vídeos da sua própria playlist.
  - Remover um aparelho invalida o token na hora.
  - Desparear faz o aparelho voltar para a tela de código e exige nova aprovação.
- **Uploads.** Lista de extensões permitidas, limite de tamanho, checagem de espaço em disco e
  conversão em fila (1 por vez), para não sobrecarregar o servidor.
- **Contêineres.**
  - App sem root, sistema de arquivos somente leitura, sem *capabilities*, `no-new-privileges`.
  - Banco sem porta exposta.
  - Healthcheck com rollback automático.

**APK**
- **Rede.** Só HTTPS quando compilado com `allowCleartext=false`. Downloads verificados por SHA-256.
  Atualização do app só com hash conferido e mesma assinatura.
- **Dados.** Sem backup de dados (`allowBackup=false`). Código minificado (R8).
- **Superfície mínima.** Nenhum componente exportado além do necessário; o receptor de instalação é privado.
- **Desempenho.**
  - Reprodução por `SurfaceView`, que usa o decodificador de hardware, com fallback de decodificador.
  - Vídeos normalizados no servidor para H.264 até Full HD, o formato mais seguro para TV Box.
  - Downloads limitados durante a reprodução e reserva de armazenamento.

## 7. Limitações conhecidas

- **MAC.** No Android 10+, o MAC real só é informado com o app como Device Owner. Sem isso aparece o MAC que
  o sistema expõe, que pode ser aleatório.
- **CPU.** No Android 8+, sem root, o uso de CPU do aparelho inteiro nem sempre é acessível. Nesse caso o painel
  mostra o uso do próprio app, com a indicação "(só o app)". Temperatura só aparece se o TV Box expuser o sensor.
- **Reinício remoto** do aparelho exige Device Owner (Android 7+). Sem ele, o painel mostra que o comando
  falhou; use "Reiniciar app".
