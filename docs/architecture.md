# Da edição ao resultado

```mermaid
flowchart LR
    W["Worktree no Mac"] --> C["Cliente e snapshot"]
    C -->|SSH| Q["Fila SQLite no Deck"]
    Q --> S["Admissão por projeto e memória"]
    S --> T["Worktree e container da tarefa"]
    T -->|saída e código de término| R["Logs e resultado"]
    Q --> H["HTTP local no Deck"]
    R --> H
    H --> D["Tela do Plasma"]
    H -->|túnel SSH| M["Controles no Mac"]
```

## Identidade e isolamento

O cadastro associa o diretório Git comum de um repositório no Mac a um nome e a um perfil. Esse diretório é compartilhado pelas suas worktrees. O cliente calcula a árvore a partir dos arquivos atuais, confere novamente a origem e entrega um bundle com um commit sem pais. O Deck confere o commit e a árvore antes de executar a tarefa. Um resultado identifica o conteúdo aceito mesmo se a branch do Mac avançar depois.

O serviço mantém um repositório Git por projeto, uma referência por tarefa e um worktree descartável. A imagem resolvida fica registrada no resultado. Para Mix, a chave do cache inclui o projeto, a imagem, o lockfile e uma vaga reservada. Duas execuções simultâneas recebem vagas distintas e bancos independentes.

## Transições da fila

| Estado observado | Como acontece |
|---|---|
| Na fila | O upload foi aceito e o registro foi gravado em SQLite. |
| Em execução | Uma transação reserva a vaga, o teto de memória e uma estimativa conservadora de consumo. O tempo exibido inclui a preparação do worktree e das dependências. |
| Passou ou falhou | O processo terminou e o executor registrou o código de saída. |
| Cancelado ou interrompido | Houve um pedido de cancelamento ou o serviço reiniciou com a tarefa em andamento. |
| Expirou ou atingiu limite | O executor encerrou a tarefa por tempo, crescimento do log ou espaço em disco. |

Um observador lê as mudanças de estado confirmadas no SQLite a cada 0,6 s e avisa os painéis conectados por Server-Sent Events. Cada painel busca o estado atual ao receber o aviso ou reconectar. Uma consulta periódica mantém o acompanhamento se o fluxo cair e atualiza CPU, memória e logs. O inventário de disco roda separadamente, com uma única medição compartilhada por estação. O Mac pode cair durante uma execução sem retirar sua vaga ou perder o resultado. A identificação da estação, persistida no banco, permite ao diagnóstico confirmar que as conexões SSH e HTTP chegaram ao mesmo Deck.


## Admissão elástica

Cada tarefa mantém o teto de RAM solicitado (1,25 / 2,5 / 5 GiB). Para tarefas maiores, o executor consulta os oito resultados locais mais recentes do mesmo projeto e comando completo em 14 dias. Exige ao menos três sucessos com medição. Cancelamentos explícitos não contam como sucessos, mas seus picos entram no cálculo. Falhas, código 137 em cancelamento ou sucesso sem medição desativam a previsão. A reserva considera o maior pico e o consumo atual com margem de 25% mais 256 MiB, arredondados para cima em blocos de 128 MiB, entre 1,25 GiB e o teto solicitado.

Para admitir uma tarefa, o executor parte de `MemAvailable`, separa 1.536 MiB para o sistema e desconta quanto os containers ativos ainda podem crescer. Sem jogo e com baixa pressão (PSI de CPU some avg60 abaixo de 25% e memória full avg10 abaixo de 1%), pode descontar até 1.024 MiB da diferença entre tetos e previsões das tarefas ativas, uma única vez para o conjunto. Se todas chegarem aos seus tetos, a folga calculada para o sistema pode cair a 512 MiB. A tarefa nova entra pelo valor integral. Os limites do grupo e dos cgroups ancestrais sempre consideram a soma integral dos tetos, inclusive com a margem extra. O limite de sete CPUs lógicas do grupo e de três por tarefa permanece.

O limite de vagas e a ordem FIFO dentro de cada projeto permanecem. A decisão e a justificativa do painel usam o mesmo cálculo; a reserva estimada é persistida na tarefa no ato da admissão. A rota de status expõe os tetos, reservas estimadas, pressão e margem elástica no objeto `scheduler`. O modo nominal funciona mesmo quando os sensores não estão disponíveis.
