# Deck Runner no Modo Jogo

O serviço da fila inicia com a conta Linux. Este complemento opcional acrescenta um resumo à interface do Steam quando você entra no Modo Jogo. O painel completo só abre ao escolher **Jogar** no atalho.

![Exemplo da barra, da capa ao vivo e do histórico na ficha, com projetos fictícios](steam-home.png)

## O que aparece

| Onde | O que acompanhar |
|---|---|
| Topo da Home | Tarefas em execução, vagas e fila. Com a fila livre, aparece o resultado mais recente. A barra continua disponível mesmo quando o atalho sai de **Recentes**. |
| Capa do Deck Runner em **Recentes** | Projeto, tempo decorrido, CPU, GPU, memória disponível e tamanho da fila. A versão estreita prioriza a tarefa e a fila. |
| Ficha do atalho, antes de **Jogar** | Resumo e até 12 resultados em ordem de conclusão. O mais recente fica à direita. Verde indica sucesso, âmbar indica cancelamento ou interrupção e coral indica falha ou limite atingido. |

O projeto exibido é o da execução mais antiga. Se não houver execução, aparece o primeiro envio em espera ou a última conclusão. Se o Mac estiver executando uma tarefa, a barra mostra o total em andamento sem atribuir essa tarefa a uma vaga do Deck. Uma fila pausada ainda pode ter trabalho em andamento.

**Ao vivo** indica que o serviço local respondeu e o executor está ativo. Uma tarefa com falha pode aparecer ao mesmo tempo. **Sem conexão** indica falta de uma amostra válida do serviço local. Esse estado sozinho não diagnostica o Wi-Fi. Um traço indica uma medição indisponível.

## Instalar ou atualizar

A integração usa detalhes internos do cliente Steam e pode precisar de ajustes depois de uma atualização. Foi verificada no SteamOS Main em Modo Jogo, a 1280 × 800. O executor e o painel funcionam sem este complemento.

1. Conclua a [instalação no Deck](installation.md#no-deck). Use a conta do Deck, sem `sudo`, e execute os comandos na raiz do repositório **no Deck**.
2. Confira os pré-requisitos. Além do Python 3.11+ do projeto, este complemento usa `aiohttp` no Python do sistema e o depurador local do cliente Steam (CEF) já disponível. Confira o CEF no Modo Jogo, por SSH se preferir.

   ```sh
   systemctl --user is-enabled deck-runner.service
   /usr/bin/python3 -I -c 'import aiohttp; print(aiohttp.__version__)'
   ss -ltn 'sport = :8080'
   curl -fsS http://127.0.0.1:8080/json/list | python3 -c 'import json,sys; print(any(t.get("title") == "SharedJSContext" for t in json.load(sys.stdin)))'
   ```

   Espere `enabled`, uma versão do módulo, um listener restrito a `127.0.0.1:8080` e `True`. O CEF permite controlar a interface do Steam. Não exponha a porta à rede. Se o depurador não estiver disponível, use o painel normal. O instalador não liga a depuração, não instala dependências nem muda a inicialização do Steam.
3. Com o checkout atualizado, rode o mesmo comando para instalar e para atualizar.

   ```sh
   python3 steam_home/install.py
   ```

   No Modo Jogo o resumo entra na sessão atual. No Desktop ele aguarda a próxima sessão do Modo Jogo. A instalação normal do executor não atualiza o complemento. Nenhum reinício do Steam ou do Deck é necessário para aplicar o código à sessão compatível.

### Dar prioridade ao jogo

Após atualizar o executor no Deck e, se desejar, [o auxiliar do Mac](mac-worker.md), ative explicitamente a prioridade na raiz do checkout do Deck.

```sh
python3 steam_home/install.py --game-mode
```

O complemento observa a lista de aplicativos em execução do Steam, inclusive quando a Home não está visível. Jogos, demos e atalhos não Steam, como emuladores, ativam a política. O próprio atalho **Deck Runner** e ferramentas do Steam ficam de fora. Outros atalhos não Steam também podem ativá-la. A lista e os nomes dos jogos permanecem no Steam.

- **CPU**. O limite conjunto de `decktests.slice` é metade das CPUs lógicas. Em um Deck de oito threads equivale a quatro, mesmo com vários contêineres ativos. Um limite menor já existente é mantido. Ao encerrar o último jogo ou parar o complemento, a cota anterior volta. O limite vale para os testes no grupo, não para todo o sistema, a GPU ou o trabalho de preparação fora dos contêineres.
- **Novas admissões**. A quantidade de vagas locais cai pela metade, arredondada para baixo e com mínimo de uma. Os orçamentos locais somados ficam limitados a metade da RAM física para admitir novos trabalhos. Os testes já iniciados continuam no mesmo dispositivo, com seus limites originais de memória. A configuração de vagas salva permanece igual.
- **Preferência pelo Mac**. Se uma vaga autorizada estiver livre, o Deck tenta reservar a primeira tarefa compatível. Reservas manuais existentes têm prioridade. Sem capacidade, o Deck segue usando o orçamento reduzido. A pausa geral continua valendo nos dois lados. Confira os detalhes em [Executar testes no Mac](mac-worker.md).

No KDE, com a prioridade habilitada, o executor também reconhece lançamentos pelo processo Steam `reaper` com AppID da loja e executável em `steamapps/common`. Essa verificação local a cada dois segundos afeta vagas, RAM e preferência pelo Mac. Atalhos externos e jogos iniciados diretamente podem ficar de fora. A cota de CPU depende do complemento no Modo Jogo.

No Modo Jogo, o complemento consulta o cliente Steam a cada dois segundos. O sinal local em `/run/user/UID/deck-runner-playing` vence após 12 segundos sem atualização. Em `/api/status`, confira `scheduler.game_mode`, `scheduler.effective_slots` e `pool_cpus`. Com um jogo aberto, confira também `cat /sys/fs/cgroup$(systemctl --user show decktests.slice -p ControlGroup --value)/cpu.max`. No Deck de oito threads a leitura típica é `400000 100000`.

Para desativar só a prioridade, rode `python3 steam_home/install.py --no-game-mode`. Sem uma dessas opções, a atualização preserva a escolha. Por padrão uma instalação nova exibe apenas o resumo.

### Atalho opcional

A barra funciona sem atalho. A capa e a ficha exigem **um** atalho não Steam com o nome exato **Deck Runner**. Se já existir, mantenha-o. Para criar um, adicione o Google Chrome instalado via Flatpak como jogo não Steam no Desktop e edite as propriedades do atalho. No exemplo abaixo, o Chrome está instalado para o usuário `deck`.

| Campo | Valor |
|---|---|
| Nome | `Deck Runner` |
| Destino | `/usr/bin/flatpak` |
| Iniciar em | `/home/deck` |
| Opções de inicialização | `run --user com.google.Chrome --user-data-dir=/home/deck/.var/app/com.google.Chrome/config/deck-runner-display --class=deck-runner --name=deck-runner --ozone-platform=x11 --no-first-run --no-default-browser-check --disable-background-mode --start-fullscreen "--app=http://127.0.0.1:4040/?screen=1&station=1"` |

Para uma instalação de sistema do Chrome, remova `--user`. Ajuste o diretório se usar outra conta. A ordem dos recentes pertence ao Steam. O complemento não inicia o atalho, altera a biblioteca ou simula entradas. Para conferir a capa em uma instalação nova, abra o atalho uma vez e volte à Home.

## Diagnóstico e remoção

```sh
systemctl --user status deck-runner-home.service deck-runner.service
journalctl --user -u deck-runner-home.service -n 20 --no-pager
curl -fsS -o /dev/null http://127.0.0.1:4040/api/status
```

- **Sem barra**. Volte à Home e feche a busca. Aguarde até 15 segundos para o complemento encontrar o Steam. Confira os pré-requisitos, inclusive depois de atualizar o sistema. A barra se oculta em áreas muito estreitas e não cobre a busca ativa.
- **Só a barra aparece**. Confira se há exatamente um atalho com o nome correto e se ele aparece em **Recentes**. O histórico precisa de espaço no banner e de uma estrutura de página reconhecida. Temas, escalas ou versões diferentes podem mudar essa estrutura.
- **Sem conexão**. Confira primeiro o serviço da fila e a resposta local em 4040. Não publique a resposta da API, os dados do depurador ou capturas de uma fila real.
- **Interface mudou**. Para recarregar só o resumo, use `systemctl --user restart deck-runner-home.service`. Para pará-lo até a próxima sessão, use `systemctl --user stop deck-runner-home.service`.

Para remover o complemento, execute `python3 steam_home/install.py --uninstall`. O comando preserva a fila, a configuração de energia, o atalho e o perfil do navegador.

## Manutenção e testes

- `steam_home/deck-runner-home.service` acompanha `gamescope-session.target`. O código fica em `~/.local/share/deck-runner/steam-home/`. O serviço é independente de `deck-runner.service`.
- `bridge.py` confere o destino local e a origem do contexto compartilhado do Steam. Consulta `GET /api/status` aproximadamente a cada dois segundos apenas nas duas telas compatíveis. A projeção enviada à interface contém contadores, estados, tempos relativos, métricas e identificador curto de projeto. O serviço não aceita conexões ou comandos.
- `home.js` monta elementos isolados com Shadow DOM e preserva os alvos nativos de toque e controle. Descobre o ID do atalho em tempo de execução. Após cerca de 6,5 segundos sem dados válidos, o resumo sinaliza desconexão. Após cerca de 10 segundos sem o processo auxiliar, a interface se remove sozinha.
- Abra [a prévia local](../qa/steam-home.html) no navegador a partir do checkout. Ela usa dados fictícios e permite testar Home, ficha, pausa e desconexão sem Steam. Rode `python3 -m unittest test_steam_home` e, após o [preparo do WebKit](../CONTRIBUTING.md), `(cd qa && node --test steam-home.test.js)`.
- No aparelho, valide a ida e a volta da ficha, a busca, a atualização durante uma tarefa e a parada isolada do complemento. Confira que o PID de `deck-runner.service` permanece o mesmo. Preserve o protetor de tela e não use jogos ou tarefas do usuário como alvos de controle.
