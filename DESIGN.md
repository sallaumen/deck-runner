# Design da estação

A estação acompanha testes a uma distância de braço, em uma tela de 1280 × 800 ao lado de outro monitor. O estado precisa ser compreensível em um olhar. Durante a execução, as informações prioritárias são agente, projeto, tempo e vagas. Quando a fila esvazia, o último resultado de cada projeto continua visível.

| Elemento | Decisão |
|---|---|
| Superfícies | Fundo azul-petróleo escuro, planos sólidos e divisórias finas. Evitam reflexos visuais em uma tela sempre ligada. |
| Hierarquia | Estado grande à esquerda, indicador da ocupação e ajuste de vagas à direita, tarefas antes do histórico. Na área central, tarefas e fila compartilham uma lista, resultados e projetos compartilham a outra. |
| Semântica | Menta para conexão, tarefas e aprovação. Âmbar para pausa e reconexão. Coral para falhas. A régua de vagas usa as cores dos projetos nos gráficos. Cada cor acompanha texto ou uma descrição acessível. |
| Marca | Traço de retorno aberto com um segundo traço âmbar. O mesmo desenho identifica o lançador no Plasma, a aba do navegador e o cabeçalho. |
| Tipografia | Barlow e Chakra Petch locais no painel industrial, com reserva de fonte do sistema. Números e diagnósticos usam numerais tabulares ou fonte monoespaçada. |
| Estabilidade visual | Em cada tamanho de tela, a altura das linhas, a área dos avisos, a largura dos eixos e o espaço dos gráficos são definidos pelo layout. A janela do log mantém os botões no lugar enquanto o cabeçalho e a saída rolam separadamente. |
| Atualização | Mudanças na fila chegam por uma conexão de eventos. O cabeçalho mostra o último movimento e seu horário. Uma transição breve destaca a linha que mudou, com suporte a movimento reduzido. Leituras periódicas atualizam CPU, RAM e logs e cobrem reconexões. |
| Movimento | Pacotes atravessam os trilhos quando uma admissão ou conclusão foi observada; o operador reage ao evento e aos bloqueios reais. A camada visual preserva o foco e a geometria das listas; o modo reduzido elimina movimento decorativo. [Intensidade e sequência de eventos](docs/motion.md). |
| Gráficos por projeto | Gráfico combinado de 24 intervalos: envios em linha sólida, minutos em tracejado; escalas independentes compartilhadas por projeto. A fita diária usa os últimos 84 dias do registro durável (UTC). |
| Interação | Em paisagem, as listas paginam pelo número de linhas que cabe no espaço entre a ocupação e os gráficos. As setas preservam a página durante as leituras da fila. Em formato de telefone as seções ficam empilhadas. No modo de operação, filtro, pausa, logs e cancelamento têm nomes explícitos e foco visível. |

Os valores de cor e tipografia estão em `web/dashboard.css`. Valide mudanças em 1280 × 800 e 375 × 812, com a fila vazia, ativa, pausada e sem conexão. Use `scripts/preview.py` para imagens públicas.

Na tela do Deck, o espaço medido da lista e a altura das linhas determinam a paginação. Em 1280 × 800, cabem quatro tarefas por página com projeto, agente, tempo, memória e uma coluna para saída e comando. Em 800 × 500, cabem duas, com a saída acessível pelo log. Uma tarefa sozinha pode mostrar o pacote ampliado. Quando há várias, cada linha usa o mesmo símbolo do projeto que aparece na esteira. Os emblemas na lista de projetos medem 36 e 24 px, respectivamente. Os controles reservam espaço para as ações individuais.

Na tela do Deck em paisagem, toque em **Minhas tarefas** para recolher o gráfico e ampliar as duas listas. Cabem seis tarefas em 1280 × 800 e quatro em 800 × 500. O mesmo botão restaura o gráfico. A preferência fica neste navegador para cada executor. No telefone o gráfico continua disponível abaixo da lista.

O seletor de período e a paginação da legenda compartilham a mesma linha. A leitura desatualizada substitui os horários do eixo enquanto o aviso estiver visível, preservando o tamanho da lista.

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

As luzes da cabine dependem da carga real. O operador percorre as abas apenas em resposta a uma mudança observada. O painel
continua respeitando movimento reduzido e as opções de efeitos.

A bancada tem chapas de metal escuras, luzes de estado, ícones pixel art e um operador contextual. Nas duas resoluções do Deck, as listas e gráficos mantêm seus espaços; visualizações maiores exibem também a série de fluxo. A quantidade de pacotes corresponde às tarefas reais, com contador explícito para excedentes.

Nos tamanhos do Deck, **Fluxo** alterna o gráfico de ritmo por projeto com os três instrumentos globais da fila. O quadro mantém o mesmo espaço e os filtros não alteram a série global; **Ritmo** retorna ao comparativo de projetos.

O mecanismo do trilho de processamento se move apenas com tarefas ativas observadas; os pacotes não avançam ficticiamente durante a espera. Abrir um diálogo, mudar o modo de efeitos ou redimensionar a tela encerra as transferências em andamento. Até três transferências simultâneas mantêm o custo previsível. A engrenagem acompanha o deslocamento da fila e a garra transporta o pacote admitido. Só uma transição observada de execução para resultado com horário de término recebe um selo. No máximo um selo ampliado aparece por lote.

O operador dá prioridade a falhas e limites reais dentro de uma atualização com múltiplos resultados; enquanto não há bloqueio mais urgente, o botão de sua mensagem abre o log exato da tarefa, inclusive fora do filtro atual.

A fita de 12 semanas abre o detalhamento de cada período pelo toque ou controle. A fita resume os sete dias completos mais recentes. No detalhe, escolha 7, 14 ou 28 dias UTC para comparar com o período anterior, na mesma escala. Hoje fica fora da comparação. Datas anteriores ao primeiro recibo aparecem como desconhecidas.

A central de aceleradores mantém os mesmos tipos e chapas industriais da estação, com a cor de cada motor reservada para leitura e atividade real. A navegação retorna à estação na mesma origem.

A luz de pressão usa a maior utilização física conhecida entre CPU, GPU, VCN e RAM, separada das vagas e pacotes. Um dispositivo ocupado sem testes tem aviso de carga, não pacotes fictícios; o bloqueio de disco tem luz crítica.

## Identidade local

Toque no nome do executor no rodapé para escolher um nome local e os ícones
dos projetos. A preferência fica neste navegador, separada pelo identificador
da instância. Limpar o nome mostra o nome do símbolo escolhido. **Usar ícone padrão**
volta à configuração do executor ou, na ausência dela, ao ícone automático.
Os símbolos de Steam Deck, Windows e Mac identificam a estação localmente. A conexão e a fila permanecem as mesmas.

A fila mostra a ordem de chegada global. Ao entrar em execução, o pacote na garra passa a mostrar a vaga atribuída pelo executor dentro do projeto. A vaga aparece também na linha e no log, contando a partir de 01. Ela permanece estável quando outra tarefa termina. Sem uma vaga informada, vale o símbolo ou a sigla do tipo de tarefa. Em 800 × 500, o pacote reserva 12 px para o ícone do projeto e mantém só um código ao lado. Em 1280 × 800, o símbolo do tipo cabe junto ao número da vaga.

Nos controles, o trilho estreito mostra só o símbolo do projeto. A doca vazia tem uma ilustração estática e só aparece quando o executor está disponível e sem tarefas. A arte detalhada fica reservada ao selo ampliado. Os olhos do operador indicam repouso, atenção à execução, espera, sucesso, falha ou perda de sinal. O texto e o acesso ao log continuam disponíveis com os efeitos desligados.

A doca exibe até cinco entregas com horário de término registrado. A marca sob a caixa identifica a entrega descrita na legenda. O foco do controle tem prioridade sobre o ponteiro. Sem seleção, a doca acompanha a falha ou o limite em destaque enquanto o aviso estiver visível. Depois volta à entrega mais recente. Um toque na caixa abre diretamente o log.

## Consultas no painel

Toque no gráfico para abrir os envios e o tempo por projeto no intervalo tocado.
Com o direcional, selecione **Ritmo por projeto** para começar pelo intervalo mais
recente. A consulta mantém a janela e o filtro da abertura enquanto o painel se
atualiza. Os horários são locais. A fita semanal inteira abre a comparação em UTC.

Em logs longos, **Ir ao início** permite revisar as linhas disponíveis. Se chegar
outra saída enquanto você lê, **Ver nova saída** leva ao lote mais recente.
Nos detalhes de aceleração, as réguas comparam a duração de cada etapa à mais
longa daquele recibo. Etapas sem medição ficam sem régua.

O contador entre as setas abre a seleção de página. No controle, use o
direcional no seletor para mudar de página e A para confirmar. B volta sem
alterar a seleção. Há atalhos para as extremidades e saltos de dez páginas.
Se a fila encolher, o destino acompanha a última página disponível.

Ao tocar num pacote, a estação mostra a página da tarefa e destaca a linha e o pacote em âmbar. O título da esteira troca de aba sem selecionar um pacote. Enquanto um link da tarefa tem foco, a página acompanha as mudanças de posição e a passagem da fila para execução. Voltar do log aberto pela linha reencontra a tarefa ativa pelo identificador. Mudar de página manualmente encerra esse acompanhamento.

Em Projetos, a fração mostra as execuções atuais sobre o limite do projeto. A régua inferior reserva uma divisão por vaga, até 32. A contagem ao lado do nome indica a fila. A régua respeita a intensidade dos efeitos e só interpola leituras do mesmo projeto com o mesmo limite. Uma nova leitura durante o movimento começa na posição visível da barra. Se o operador reduzir o limite abaixo da ocupação, a fração mantém a contagem real e a régua fica cheia.

Com o título da tarefa em foco, use esquerda e direita para percorrer as
tarefas da aba na ordem da esteira. As setas seguem o filtro de projeto e
atravessam páginas. A abre o log e B retorna à tarefa. Nos extremos da
lista, o direcional volta a procurar o controle mais próximo na tela.

Em **Identidade da estação**, selecione o projeto e toque em **Fixar no topo**.
Uma marca âmbar identifica o projeto fixado. Fixar outro substitui a marca
anterior. **Desafixar** restaura a ordem por atividade. A preferência fica
neste navegador por executor e só altera a lista de projetos. As tarefas
continuam na ordem do executor. Os pontos nos símbolos indicam outros
projetos que já os usam. Você pode compartilhar um símbolo ou mudar a cor.
