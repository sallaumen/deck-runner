# Design da estação

A estação acompanha testes a uma distância de braço, em uma tela de 1280 × 800 ao lado de outro monitor. O estado precisa ser compreensível em um olhar. Durante a execução, as informações prioritárias são agente, projeto, tempo e vagas. Quando a fila esvazia, o último resultado de cada projeto continua visível.

| Elemento | Decisão |
|---|---|
| Superfícies | Fundo azul-petróleo escuro, planos sólidos e divisórias finas. Evitam reflexos visuais em uma tela sempre ligada. |
| Hierarquia | Estado grande à esquerda, indicador da ocupação e ajuste de vagas à direita, tarefas antes do histórico. Na área central, tarefas e fila compartilham uma lista, resultados e projetos compartilham a outra. |
| Semântica | Menta para conexão, tarefas e aprovação. Âmbar para pausa e reconexão. Coral para falhas. A régua de vagas usa as cores dos projetos nos gráficos. Cada cor acompanha texto ou uma descrição acessível. |
| Marca | Traço de retorno aberto com um segundo traço âmbar. O mesmo desenho identifica o lançador no Plasma, a aba do navegador e o cabeçalho. |
| Tipografia | Fonte de interface do sistema, com Inter quando disponível. Números e diagnósticos em fonte monoespaçada. Os recursos visuais são locais. |
| Estabilidade visual | Em cada tamanho de tela, a altura das linhas, a área dos avisos, a largura dos eixos e o espaço dos gráficos são definidos pelo layout. A janela do log mantém os botões no lugar enquanto o cabeçalho e a saída rolam separadamente. |
| Atualização | Mudanças na fila chegam por uma conexão de eventos. O cabeçalho mostra o último movimento e seu horário. Uma transição breve destaca a linha que mudou, com suporte a movimento reduzido. Leituras periódicas atualizam CPU, RAM e logs e cobrem reconexões. |
| Movimento | A fila tem um pulso âmbar. A partida cruza a linha da tarefa e traz o piloto. O placar de aprovação salta, o de falha freia. A camada visual preserva o foco e a geometria das listas. [Intensidade e sequência de eventos](docs/motion.md). |
| Gráficos por projeto | Duas séries temporais alinhadas em 24 intervalos, uma escala vertical comum a todos os projetos em cada gráfico e a mesma cor por cadastro nas linhas e na tabela de totais. |
| Interação | Em paisagem, as listas paginam pelo número de linhas que cabe no espaço entre a ocupação e os gráficos. As setas preservam a página durante as leituras da fila. Em formato de telefone as seções ficam empilhadas. No modo de operação, filtro, pausa, logs e cancelamento têm nomes explícitos e foco visível. |

Os valores de cor e tipografia estão em `web/dashboard.css`. Valide mudanças em 1280 × 800 e 375 × 812, com a fila vazia, ativa, pausada e sem conexão. Use `scripts/preview.py` para imagens públicas.

Na tela do Deck, cada execução tem sua própria faixa na cor do projeto, com agente e tarefa. A faixa abre o log daquela execução. Em 1280 × 800, duas execuções ganham linhas grandes e três ou mais usam até três linhas por página. O controle muda de página dentro da doca. Concluir uma tarefa real destaca as que já estavam rodando e continuam. Em espera, a doca mostra a primeira tarefa da fila ou o último resultado. A arte de carga aparece no espaço livre sob a lista e os gráficos usam a mesma paleta das faixas.

## Instrumentos e fluxo

A faixa de instrumentos é global, mesmo com o filtro de projeto ativo. CPU/GPU
mostram porcentagem de uso; RAM e disco mostram espaço livre e uma régua de uso
quando o total está disponível. Uma leitura ausente é "—", não zero. A reserva
de disco e o motivo de admissão do executor têm prioridade sobre indicadores
heurísticos de pressão. Nenhum controle altera automaticamente os limites.

O fluxo usa os 24 intervalos de `/api/activity.queue` quando disponíveis:
fila e execução mostram a ocupação ao fim do intervalo (linha sólida) e o
pico (tracejado); conclusões mostram encerramentos por intervalo. O número de
fila e execução no cartão é a leitura atual, não o último ponto histórico.
Em executores antigos, a seção mantém apenas as observações desta sessão
(até 30 minutos em intervalos de 15 s), sem preencher lacunas offline.

A intensidade do piloto depende da carga real, com um único ciclo de patrulha
e um único ciclo do reator, independente do número de tarefas. O painel
continua respeitando movimento reduzido e as opções de efeitos.
