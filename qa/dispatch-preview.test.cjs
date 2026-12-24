const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require('node:path').join(__dirname,'../web/dashboard.js'),'utf8');
const code=source.slice(source.indexOf('function packetKind('),source.indexOf('function projectDot('));
const context=vm.createContext({});
vm.runInContext(code,context);
const {packetKind,queueFacts}=context;
const job=(id,project,command=['mix','test'])=>({id,meta:{project,command}});
const status={slots:8,project_slots:3,disk_free:100,disk_admit:10,reason:'',scheduler:{elastic_allowed:true,pressure:{cpu_some_avg60:8,memory_full_avg10:0}}};
test('command types use argv rather than repository or label',()=>{
  for(const [command,kind,label] of [
    [['mix','lint'],'lint','Lint geral'],
    [['npm','run','lint'],'lint','Lint geral'],
    [['eslint','src/app.js'],'lint','Lint direcionado'],
    [['mix','test','test/unit.exs'],'test','Testes direcionados'],
    [['python3','-m','unittest','discover','-v'],'test','Testes'],
    [['python3.13','-m','pytest','tests/test_parser.py'],'test','Testes direcionados'],
    [['node','--test','qa/station.test.js'],'test','Testes direcionados'],
    [['npx','playwright','test'],'test','Testes gerais'],
    [['python3','-m','ruff','check'],'lint','Lint geral'],
    [['python3','-m','compileall'],'build','Compilação'],
    [['npx','-y','eslint'],'generic','Tarefa'],
    [['mix','compile'],'build','Compilação'],
    [['mix','format','--check-formatted'],'format','Formatação'],
    [['mix','docs'],'docs','Documentação'],
    [['bash','-lc','mix lint'],'generic','Tarefa'],
    [['mix','custom'],'generic','Tarefa'],
  ]){
    const actual=packetKind(job('x','lint-named-project',command));
    assert.equal(actual.id,kind); assert.equal(actual.label,label);
  }
});
test('project lanes come only from a live assignment',()=>{
  const lane = (value,state='running') => context.projectLane({state,meta:{lane:value}});
  assert.equal(lane(0),'01');
  assert.equal(lane(31),'32');
  for (const invalid of [undefined,null,'0',-1,.5,32]) assert.equal(lane(invalid),'');
  for (const state of ['queued','passed','failed']) assert.equal(lane(2,state),'');
  assert.equal(context.projectLane(null),'');
});
test('arrival rank and position within project never change for filtering',()=>{
  const q=[job('1','a'),job('2','b'),job('3','a')];
  const f=queueFacts(status,[],q,false);
  assert.equal(f.get('3').rank,3);assert.equal(f.get('3').within,2);assert.equal(f.get('3').code,'preceding');
});
test('project cap and pressure produce separate facts, later jobs wait for the head',()=>{
  const active=[job('a1','a'),job('a2','a'),job('a3','a')];
  const q=[job('1','a'),job('2','b'),job('3','b')];
  const s={...status,reason:'Aguardando memória para a próxima tarefa. Margem elástica indisponível.',scheduler:{elastic_allowed:false,pressure:{cpu_some_avg60:36.7,memory_full_avg10:.1}}};
  const f=queueFacts(s,active,q,false);
  assert.equal(f.get('1').code,'project');assert.equal(f.get('2').code,'cpu');assert.equal(f.get('3').code,'preceding');
});
test('high CPU alone does not imply refusal',()=>{
  const q=[job('1','b')];
  assert.equal(queueFacts({...status,cpu_percent:98},[],q,false).get('1').code,'waiting');
  assert.equal(queueFacts({...status,reason:'Aguardando memória'},[],q,false).get('1').code,'memory');
  assert.equal(queueFacts({...status,reason:'Aguardando memória. Margem elástica indisponível.',scheduler:{elastic_allowed:false,pressure:{}}},[],q,false).get('1').code,'memory');
});
test('global gate overrides unproven per-task causes',()=>{
  const q=[job('1','b')];
  assert.equal(queueFacts({...status,paused:true},[],q,false).get('1').code,'paused');
  assert.equal(queueFacts({...status,disk_free:1},[],q,false).get('1').code,'disk');
  assert.equal(queueFacts({...status,slots:1},[job('a','a')],q,false).get('1').code,'slots');
  assert.equal(queueFacts(status,[],q,true).get('1').code,'offline');
});
test('a reported memory wait separates test reservations from host memory',()=>{
  const reason='Aguardando memória para a próxima tarefa. Margem elástica indisponível por pressão do sistema ou falta de telemetria.';
  const scheduler={nominal_pool_mib:10240, hard_reserved_mib:10240, elastic_allowed:false,pressure:{cpu_some_avg60:35.5}};
  const detail = overrides => queueFacts({...status,reason,scheduler,...overrides},[],[job('a','b')],false).get('a').detail;
  assert.equal(detail({}), '10 de 10 GiB reservados · CPU sob pressão (35,5% PSI)');
  assert.equal(detail({scheduler:{...scheduler,pressure:{}}}), '10 de 10 GiB reservados · Margem extra indisponível');
  assert.equal(detail({scheduler:null}), reason);
  assert.match(detail({scheduler:{...scheduler,hard_reserved_mib:11264}}), /11 GiB reservados · nominal 10 GiB/);
  assert.match(detail({scheduler:{...scheduler,hard_reserved_mib:7680}}), /7680 de 10240 MiB reservados/);
  assert.equal(detail({reason:'Aguardando memória livre no Deck.'}), 'Aguardando memória livre no Deck.');
  assert.doesNotMatch(detail({reason:''}), /reservados/);
});

test('live admission capacity takes precedence over raw task caps',()=>{
  const reason='Aguardando memória para a próxima tarefa.';
  const scheduler={nominal_pool_mib:14336,hard_reserved_mib:8960,admission_mib:62,waiting_mib:1280,memory_bound:'host'};
  const fact=queueFacts({...status,reason,scheduler},[],[job('1','p')],false).get('1');
  assert.equal(fact.detail,'Cabem 62 MiB · mínimo 1280 MiB · RAM do Deck');
  assert.equal(fact.code,'memory');
  const blocked={...scheduler,admission_mib:0,memory_bound:'cgroup'};
  assert.match(context.memoryWait({reason,scheduler:blocked}).detail,/Cabem 0 MiB .*Limite do Linux/);
});
