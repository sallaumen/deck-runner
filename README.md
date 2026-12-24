# Deck Runner

Execute os testes de um worktree do Mac em um Steam Deck. O cliente envia um snapshot por SSH, incluindo edições locais. O Deck mantém a fila e o resultado mesmo se o Mac desconectar.

Para integrar várias branches, consulte o [trem de integração](docs/trem.md). Use `./trem.py status` para ver os trens e a fila sem interferir neles.

## Envie um teste

Em um projeto já cadastrado, execute estes comandos na sessão e na pasta que contêm as mudanças. O exemplo usa o perfil Mix.

```sh
RUNNER="$HOME/.local/bin/deck-runner"
"$RUNNER" preflight --repo .
```

Com `ready: true`, envie o comando que cobre a alteração. Guarde os campos `id` e `tree` do JSON retornado.

```sh
"$RUNNER" submit --repo . --agent "Codex · tarefa 42" --label "Regras de pagamento" -- mix test
"$RUNNER" wait ID --summary
```

Substitua `ID` pelo identificador recebido. O resumo cabe em uma linha de JSON e traz o projeto, o comando, a árvore testada, o estado, o código de saída e a última contagem reconhecida no log. Relate a contagem quando `test_summary` estiver preenchido. Em caso de falha, o campo `next` indica como ler a saída relevante. [Campos do resultado e códigos de saída](docs/projects.md#contrato-de-execução).

## Validação por sessão e por worktree

- **Preflight bloqueado.** Abra o arquivo indicado em `guide` e procure o valor de `code`. O envio depende do SSH. O painel também é verificado por `doctor`. [Diagnóstico por código](docs/operations.md#decisão-da-frente-antes-do-envio).
- **Outra frente com acesso ao Mac.** Confirme a pasta, o HEAD e as edições locais antes do envio. O caminho padrão usa OpenSSH. Se a equipe já usa Remote Desktop Commander, o PID de `start_process` pertence ao Mac. Leia a saída desse processo para obter o ID do Deck.
- **O envio perdeu a conexão.** Com ID, retome `wait ID --summary`. Sem ID, procure o agente, o projeto e o rótulo em `status --json` antes de reenviar. Depois de editar o código, envie outro snapshot.

## Instale a bancada

Siga o [guia do Deck e do Mac](docs/installation.md). Cadastre a pasta principal uma vez com o perfil, a porta e o usuário de banco do projeto. Após a instalação, abra **Testes no Deck** na Mesa ou os [controles no Mac](http://127.0.0.1:4040/).

![Painel do Deck Runner com duas tarefas fictícias e a ocupação por projeto](docs/station.png)

No Modo Jogo, acompanhe a fila no topo da Home, veja os recursos na capa e confira as últimas 12 execuções na ficha do atalho. [Prévia e instalação do resumo opcional](docs/steam-home.md).

## Experimente em um minuto

Para abrir a prévia de leitura com dados fictícios, use Git e Python 3.11+.

```sh
git clone https://github.com/sallaumen/deck-runner.git
cd deck-runner
python3 scripts/preview.py
```

Abra a [prévia local](http://127.0.0.1:4041/?screen=1). Use `--state idle` ou `--state paused` para experimentar outros estados.

| Preciso de… | Guia |
|---|---|
| Perfis Mix, Node, Python e customizados, cadastro e snapshots | [Projetos e agentes](docs/projects.md) |
| Transcrição local de áudio em português na GPU do Deck | [Whisper por SSH](docs/whisper.md) |
| Transcodificação H.264/AAC no motor de vídeo do Deck | [VA-API por SSH](docs/video.md) |
| Diagnóstico, painel ao vivo e benchmarks dos aceleradores | [Central de aceleradores](docs/accelerators.md) |
| Fila, disco, reconexão, Steam Link ou atualização | [Operação e recuperação](docs/operations.md) |
| Estados, isolamento e controles de acesso | [Arquitetura](docs/architecture.md) e [modelo de confiança](SECURITY.md) |
| Testes da bancada e alterações na interface | [Como contribuir](CONTRIBUTING.md), [design](DESIGN.md) e [efeitos da estação](docs/motion.md) |

Distribuído sob a [licença MIT](LICENSE).

Para ajudar a fila automaticamente, desviar uma tarefa ou reservar uma vaga, consulte [Executar no Mac](docs/mac-worker.md). A [prioridade de jogos](docs/steam-home.md#dar-prioridade-ao-jogo) opcional limita a CPU dos testes a 50% e prefere o Mac autorizado enquanto você joga.
