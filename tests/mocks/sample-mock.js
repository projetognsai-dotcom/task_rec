/* Task REC — scripted stand-in for Claude in tests (owner: guide). CONTRACTS §3, §10.
 *
 * window.__TR_SAMPLE_MOCK__(input, opts) answers by kind (opts.kind, or the "[[taskrec:<kind>]]" marker on the
 * first line of the prompt) with realistic pt-BR JSON or text, so every flow runs without Claude:
 *   objective, discover.step (page-driven: reads the snapshot lines the guide sends), steps.clean, template.read,
 *   script.final, chat, task.edit, exec.recover, exec.check, vault.chat, pop.text, video.script (+ a default).
 * Extras for tests:
 *   __TR_SAMPLE_MOCK__.register(kind, fn)   override one kind: fn(text, opts, ctx) → object|string
 *   __TR_SAMPLE_MOCK__.calls                [{kind, at, images, chars}] (newest last)
 *   __TR_SAMPLE_MOCK__.delay = 150          ms before each answer (window.__TR_MOCK_DELAY__ also works)
 *   __TR_SAMPLE_MOCK__.fail = {kind: code}  make the next call of that kind reject with {code}
 * The mock streams text answers in a few chunks through opts.onText when it is given.
 */
(() => {
  'use strict';
  const custom = new Map();
  const calls = [];
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const textOf = (input) => (Array.isArray(input) ? input.map((t) => (typeof t === 'string' ? t : t && typeof t.content === 'string' ? t.content : Array.isArray(t?.content) ? t.content.map((c) => c.text || '').join('\n') : '')).join('\n\n') : String(input ?? ''));
  const kindOf = (text, opts) => (opts && opts.kind) || ((/^\[\[taskrec:([^\]]+)\]\]/.exec(text) || [])[1]) || 'chat';
  /** Text between a header line and the next "FIM…" line (or the end). */
  const section = (text, head, stop) => {
    const i = text.indexOf(head);
    if (i < 0) return '';
    let s = text.slice(i + head.length);
    const ends = [stop, '\nFIM DOS DADOS', '\nFIM DO ARQUIVO'].filter(Boolean).map((e) => s.indexOf(e)).filter((n) => n >= 0);
    if (ends.length) s = s.slice(0, Math.min(...ends));
    return s.replace(/^\s*\n/, '');
  };
  const jsonAfter = (text, head) => { try { return JSON.parse(section(text, head).trim()); } catch { return null; } };
  const line = (text, key) => ((new RegExp('^' + key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*(.*)$', 'm').exec(text) || [])[1] || '').trim();
  const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const CNPJ = /\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}/;
  const cap1 = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

  /* ------------------------------------------------------------ kinds */
  const K = {};

  K.objective = (t) => {
    const ans = (/"""([\s\S]*?)"""/.exec(t) || [])[1] || '';
    const a = ans.trim();
    if (/\?\s*$/.test(a) && a.length < 140) {
      return { isQuestion: true, answer: 'Boa pergunta! O objetivo é o resultado que a tarefa entrega no fim — por exemplo, “a certidão do cliente salva em PDF na pasta dele”. Pode me contar com suas palavras.', restate: '', site: '' };
    }
    const site = ((/(https?:\/\/[^\s"]+)|((?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:gov\.br|com\.br|org\.br|br|com))\b/i.exec(a) || [])[0] || '').replace(/[.,;]+$/, '');
    let body = a.replace(site, '').replace(/\b(no site|pelo site|site)\s*$/i, '').replace(/\s+/g, ' ').trim().replace(/[.,;:]+$/, '');
    body = body.replace(/^(serve para|serve pra|é para|é pra|pra|para|quero|eu quero|preciso|eu preciso)\s+/i, '');
    if (!/^[a-zà-ú]+(r|r-se)\b/i.test(body)) body = 'Fazer ' + body.charAt(0).toLowerCase() + body.slice(1);
    const restate = cap1(body) + (/certid/i.test(body) && !/pdf/i.test(body) ? ' e salvar o PDF da certidão.' : '.');
    return { isQuestion: false, answer: '', restate, site };
  };

  K['discover.step'] = (t) => {
    const site = line(t, 'SITE:');
    const url = line(t, 'URL:');
    const captcha = /CAPTCHA NA TELA:\s*sim/i.test(t);
    const page = section(t, 'ELEMENTOS:\n');
    const els = [];
    const re = /^(e\d+) \| ([^|]+?) \| "([^"]*)"(.*)$/gm;
    let m;
    while ((m = re.exec(page))) {
      const rest = m[4] || '';
      const attr = (k) => ((new RegExp(k + '="([^"]*)"').exec(rest) || [])[1] || '');
      els.push({ ref: m[1], role: m[2].trim(), name: m[3], label: attr('label'), placeholder: attr('placeholder'), value: attr('value'), type: ((/type=(\S+)/.exec(rest) || [])[1] || ''), checked: /\[marcado\]/.test(rest) });
    }
    const done = section(t, 'PASSOS JÁ FEITOS:\n', '\n\nÚLTIMAS AÇÕES');
    const last = section(t, 'ÚLTIMAS AÇÕES (com resultado):\n', '\n\nRESPOSTAS DA PESSOA');
    const answers = section(t, 'RESPOSTAS DA PESSOA:\n', '\n\nPÁGINA AGORA');
    const find = (rx, roles) => els.find((e) => rx.test(norm(`${e.name} ${e.label} ${e.placeholder}`)) && (!roles || roles.test(e.role)));
    if (!url || /^about:blank/i.test(url) || !els.length) return { say: 'Abri o site.', action: { type: 'goto', url: site }, done: false, needUser: null, ask: null };
    if (/baix|download/i.test(norm(done)) || /“baixar/i.test(last)) return { say: 'Pronto: a certidão foi baixada. Cheguei ao resultado.', action: null, done: true, needUser: null, ask: null };
    const field = find(/cnpj/, /textbox|input|text/i);
    if (field && !field.value) {
      const ans = (CNPJ.exec(answers) || [])[0];
      if (!ans) return { say: 'Encontrei o campo do CNPJ.', action: null, done: false, needUser: null, ask: 'Para preencher o formulário, preciso de um CNPJ de exemplo. Qual CNPJ eu uso neste teste?' };
      return { say: `Preenchi o CNPJ com ${ans}.`, action: { type: 'fill', ref: field.ref, value: ans }, done: false, needUser: null, ask: null };
    }
    const robot = find(/robo|captcha/, /checkbox/i);
    if (captcha || (robot && !robot.value && !robot.checked)) {
      return { say: 'Apareceu a verificação “Não sou um robô”.', action: null, done: false, needUser: { kind: 'captcha', message: 'Marque a caixa “Não sou um robô” na tela ao vivo, aqui em cima. Depois aperte “Já resolvi”.' }, ask: null };
    }
    const dl = find(/baixar|download/, /button|link/i);
    if (dl) return { say: 'Cliquei em “Baixar PDF”.', action: { type: 'click', ref: dl.ref }, done: false, needUser: null, ask: null };
    const emit = find(/emitir|gerar|consultar/, /button/i);
    if (emit) return { say: 'Cliquei em “' + emit.name + '”.', action: { type: 'click', ref: emit.ref }, done: false, needUser: null, ask: null };
    // a "certidão" link not clicked yet (the negative one first)
    const clicked = norm(done + '\n' + last);
    const certs = els.filter((e) => /certid/.test(norm(e.name)) && /link|button/i.test(e.role) && !clicked.includes(norm(e.name).slice(0, 28)));
    const cert = certs.find((e) => /negativa/.test(norm(e.name))) || certs[0];
    if (cert) return { say: 'Cliquei em “' + cert.name + '”.', action: { type: 'click', ref: cert.ref }, done: false, needUser: null, ask: null };
    return { say: 'Cheguei ao fim do caminho.', action: null, done: true, needUser: null, ask: null };
  };

  const CATS = [['Certidões', /certid|cnd|crf/], ['Notas fiscais', /nota|nfs|nf-e/], ['Boletos e guias', /boleto|guia|darf|\bdas\b/], ['Impostos', /impost|iss|icms/], ['Folha e DP', /folha|ferias|admiss/], ['Cadastros', /cadastr/], ['Estoque', /estoque/], ['Relatórios', /relat/]];
  const catOf = (s) => (CATS.find(([, rx]) => rx.test(norm(s))) || ['Outros'])[0];

  K['steps.clean'] = (t) => {
    const acts = jsonAfter(t, 'AÇÕES GRAVADAS (JSON):\n') || [];
    const title = line(t, 'TAREFA:');
    const fix = line(t, 'PEDIDO DE CORREÇÃO DA PESSOA:');
    const steps = [], vars = [];
    let prev = null;
    acts.forEach((a, i) => {
      if (!a || a.acao === 'wait' || a.acao === 'scroll') return;
      if (prev && a.acao === 'goto' && prev.acao === 'goto') { steps[steps.length - 1].from = [i]; prev = a; return; }
      const st = { from: [i], desc: a.desc || `Passo ${i + 1}`, var: null, human: !!a.pessoa || a.acao === 'human', optional: false };
      if (a.acao === 'fill' && a.valor && CNPJ.test(a.valor)) {
        st.var = 'cnpj'; st.desc = `Preencha “${a.alvo || 'CNPJ'}” com o CNPJ do cliente`;
        if (!vars.length) vars.push({ name: 'cnpj', label: 'CNPJ do cliente', example: a.valor, kind: 'cnpj' });
      }
      if (a.acao === 'goto') st.desc = a.site ? `Abra o site ${String(a.site).replace(/^https?:\/\//, '').replace(/\/$/, '')}` : st.desc;
      if (a.acao === 'download' || a.baixou) st.desc = `Clique em “${a.alvo || 'Baixar PDF'}” para baixar o arquivo`;
      steps.push(st); prev = a;
    });
    // corrections such as "tira o passo 3"
    const rm = /tir[ae]\w*\s+o\s+passo\s+(\d+)/i.exec(fix);
    if (rm) steps.splice(Number(rm[1]) - 1, 1);
    const secret = acts.some((a) => /senha/i.test(a.valor || ''));
    return { steps, vars, access: { kind: secret ? 'login' : 'none', note: '' }, category: catOf(title), summary: `A tarefa tem ${steps.length} passos.` };
  };

  K['template.read'] = (t) => {
    const body = section(t, 'CONTEÚDO DO ARQUIVO (início):\n').split('\n').filter((l) => l.trim() && !/^###/.test(l));
    const sep = (body[0] || '').split(';').length > (body[0] || '').split(',').length ? ';' : ',';
    const cols = (body[0] || '').split(sep).map((c) => c.replace(/^"|"$/g, '').trim()).filter(Boolean);
    const rows = Math.max(0, body.length - 1);
    const use = (c) => (/cnpj/i.test(c) ? 'o CNPJ de cada cliente — é o dado que muda a cada execução' : /raz|nome|cliente/i.test(c) ? 'o nome do cliente, para você conferir' : /venc|valid|data/i.test(c) ? 'a data de validade, que o Task REC pode atualizar' : /situa|status/i.test(c) ? 'a situação da certidão' : 'informação de apoio');
    const cn = cols.find((c) => /cnpj/i.test(c));
    return {
      summary: `É a planilha de controle com ${rows} clientes. As colunas são ${cols.join(', ')}.`,
      rows, columns: cols.map((c) => ({ name: c, use: use(c) })),
      howUsed: [cn ? `Para cada cliente da planilha, eu pego o CNPJ da coluna “${cn}” e emito a certidão.` : 'Eu uso a planilha como lista de clientes.', 'No fim, o arquivo de cada cliente vai para a pasta de destino.'],
      links: cn ? [{ column: cn, var: 'cnpj' }] : [],
    };
  };

  K['script.final'] = (t) => {
    const d = jsonAfter(t, 'DADOS (JSON):\n') || {};
    const n = (d.passos || []).length;
    const title = d.titulo || 'a tarefa';
    const site = String(d.site || '').replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    const exec = n <= 12 ? { model: 'claude-haiku-5-5', effort: 'low', reason: `São ${n} passos simples, sempre no mesmo caminho: o modelo mais leve faz com confiança, rápido e gastando pouco.` }
      : { model: 'claude-haiku-5-5', effort: 'medium', reason: 'Tem bastante passo, mas o caminho é estável: o modelo leve com um pouco mais de atenção resolve.' };
    return {
      desc2: `${cap1(String(d.objetivo || title).replace(/\.$/, ''))}${site ? ` no site ${site}` : ''}.`.slice(0, 140),
      descFull: `${cap1(String(d.objetivo || title).replace(/\.$/, ''))}. A tarefa usa o site ${site || 'indicado'}, preenche os dados do cliente e salva o resultado${d.pastaDeDestino ? ` em ${d.pastaDeDestino}` : ''}.${d.gravadoPor ? ` Gravada por ${d.gravadoPor}.` : ''}`,
      category: catOf(`${title} ${d.objetivo || ''}`),
      output: { kind: 'download', fileName: d.nomeDoArquivo || `${title} {{data}}.pdf` },
      success: { text: /certid/i.test(title) ? 'Certidão emitida' : '' },
      exec,
    };
  };

  K.chat = (t) => {
    const q = (/PERGUNTA:\s*([\s\S]*)$/.exec(t) || [])[1] || '';
    if (/senha/i.test(q)) return 'Fique tranquilo: o Task REC **nunca grava senhas**. Quando você digita uma senha, ela fica escondida, e na hora de rodar quem digita é o cofre (ou você mesmo, na tela ao vivo).';
    if (/demora|tempo|quanto/i.test(q)) return 'A gravação leva uns 10 minutos. Depois de pronta, a tarefa costuma rodar em menos de um minuto por cliente.';
    if (/errar|erro|errei/i.test(q)) return 'Errar faz parte! Se clicar no lugar errado, continue normalmente. Na conferência dos passos a gente tira o que não precisa.';
    return 'Boa pergunta! Pense no Task REC como um ajudante que aprende olhando você fazer uma vez. Depois ele repete sozinho, sempre do mesmo jeito, e te chama quando precisar de você.';
  };

  K['task.edit'] = (t) => {
    const p = (/PEDIDO:\s*([\s\S]*)$/.exec(t) || [])[1] || '';
    const d = jsonAfter(t, 'DADOS DA TAREFA (JSON):\n') || {};
    let m;
    if ((m = /nome do arquivo[^"“]*["“]([^"”]+)["”]/i.exec(p))) {
      const pat = m[1].replace(/\{([^}]+)\}/g, '{{$1}}');
      return { answer: `Posso mudar o nome dos arquivos salvos para “${m[1]}”. Assim fica mais fácil achar cada um na pasta.`, change: { summary: 'mudou o nome dos arquivos salvos', fileNamePattern: pat } };
    }
    if ((m = /(?:renomei?a|muda o nome da tarefa|trocar o nome)[^"“]*["“]([^"”]+)["”]/i.exec(p))) {
      return { answer: `Combinado: a tarefa passa a se chamar “${m[1]}”.`, change: { summary: `renomeou para “${m[1]}”`, title: m[1] } };
    }
    if ((m = /passo\s+(\d+)[^"“]*["“]([^"”]+)["”]/i.exec(p))) {
      return { answer: `Vou ajustar a descrição do passo ${m[1]}.`, change: { summary: `alterou o passo ${m[1]}`, steps: [{ n: Number(m[1]), desc: m[2] }] } };
    }
    if ((m = /tir[ae]\w*\s+o\s+passo\s+(\d+)/i.exec(p))) {
      return { answer: `Posso tirar o passo ${m[1]}. Os outros continuam iguais.`, change: { summary: `tirou o passo ${m[1]}`, removeSteps: [Number(m[1])] } };
    }
    return { answer: `A tarefa “${d.titulo || ''}” tem ${(d.passos || []).length} passos. Para mudar alguma coisa, me diga o quê — por exemplo, o nome do arquivo salvo ou a descrição de um passo.`, change: null };
  };

  K['exec.recover'] = (t) => {
    const want = norm((/PASSO:\s*([^\n(]*)/.exec(t) || [])[1] || '');
    const els = [];
    const re = /^(e\d+) \| ([^|]+?) \| "([^"]*)"/gm;
    let m;
    while ((m = re.exec(t))) els.push({ ref: m[1], name: m[3] });
    const words = want.split(/[^a-z0-9]+/).filter((w) => w.length > 3);
    const hit = els.find((e) => words.some((w) => norm(e.name).includes(w)));
    return hit ? { ref: hit.ref, action: null, reason: `O botão mudou de lugar; agora ele se chama “${hit.name}”.` } : { ref: null, action: 'retry', reason: 'Não achei o item; vou esperar a página carregar e tentar de novo.' };
  };
  K['exec.check'] = () => ({ ok: true, reason: 'O resultado esperado apareceu na tela.' });

  // Claude only answers free questions in the vault chat; account data is typed only in the secure form
  // (docs/requests/vault-to-guide.md), so the default answer never asks for e-mail or passwords.
  K['vault.chat'] = () => 'Boa pergunta! O Bitwarden guarda as senhas embaralhadas (criptografia AES-256) e só abre com a senha mestra de cada pessoa. O Task REC pega a senha no cofre e digita direto no site — a IA nunca vê. Se quiser, é só continuar de onde paramos.';

  K['pop.text'] = (t) => {
    const d = jsonAfter(t, 'DADOS DA TAREFA (JSON):\n') || {};
    const passos = (d.passos || []).map((p) => ({
      n: p.n, titulo: String(p.descricao || `Passo ${p.n}`).replace(/\s*\(você faz\)\s*$/, '').slice(0, 80),
      instrucao: p.pessoa ? `Faça você mesmo: ${p.oQueAPessoaFaz || p.descricao}.` : `${p.descricao || ''}${p.valor ? ` Use: ${p.valor}.` : ''}`,
      resultado: p.acao === 'goto' ? 'O site abre na tela inicial.' : p.acao === 'download' ? 'O arquivo é baixado para a pasta de destino.' : 'A tela avança para o próximo passo.',
      atencao: p.secreto ? 'A senha vem do cofre; nunca anote a senha neste documento.' : p.pessoa ? 'Este passo depende de você: o Task REC espera você resolver.' : '',
    }));
    return {
      objetivo: d.objetivo || `Padronizar a tarefa “${d.titulo || ''}”.`,
      aplicacao: `Aplica-se à área ${d.area || 'responsável'}, sempre que for preciso fazer a tarefa “${d.titulo || ''}”.`,
      responsaveis: { executa: `Equipe da área ${d.area || ''}`.trim(), acompanha: 'Coordenação da área', aprova: 'Gestor responsável' },
      definicoes: [{ termo: 'Task REC', significado: 'Programa que grava a tarefa uma vez e depois a executa sozinho.' }].concat(/cnd|certid/i.test(d.titulo || '') ? [{ termo: 'CND', significado: 'Certidão Negativa de Débitos.' }] : []),
      materiais: ['Computador com o Task REC instalado', d.site ? `Acesso ao site ${d.site}` : 'Acesso ao site da tarefa'].concat((d.dadosQueMudam || []).map((v) => `${v.rotulo} de cada cliente`)),
      passos,
      resultado: 'O documento fica salvo na pasta de destino, com o nome padronizado.',
      registros: 'A execução fica registrada no histórico do Task REC.',
      atencao: ['Confira se o CNPJ está certo antes de executar.', 'Se o site mudar, o Task REC avisa e pede ajuda.'],
    };
  };

  K['video.script'] = (t) => {
    const d = jsonAfter(t, 'DADOS (JSON):\n') || {};
    const cams = ['afastar', 'aproximar', 'deslizar', 'diagonal'];
    return {
      titulo: d.tarefa?.titulo || 'Tutorial', subtitulo: 'Passo a passo com o Task REC',
      cenas: (d.passos || []).map((p, i) => ({ passo: p.passo, legenda: String(p.descricao || '').replace(/\s*\(você faz\)/, '').slice(0, 48), rotulo: String(p.alvo || p.acao || 'Passo').split(/\s+/).slice(0, 2).join(' '), camera: i === 0 ? 'afastar' : cams[i % cams.length], zoom: p.caixa ? 1.8 : 1.1, segundos: p.digita ? 6 : 4.5 })),
    };
  };

  /* ------------------------------------------------------------ entry */
  const mock = async function sampleMock(input, opts = {}) {
    const text = textOf(input);
    const kind = kindOf(text, opts);
    calls.push({ kind, at: Date.now(), images: (opts.images || []).length, chars: text.length });
    const ms = mock.delay ?? window.__TR_MOCK_DELAY__ ?? 140;
    if (ms) await sleep(ms);
    if (opts.signal && opts.signal.aborted) throw { code: 'cancelled', message: 'aborted' };
    if (mock.fail && mock.fail[kind]) { const code = mock.fail[kind]; delete mock.fail[kind]; throw { code, message: 'mock failure' }; }
    const fn = custom.get(kind) || K[kind] || ((t, o) => (o.json ? {} : 'Certo! Entendi.'));
    let out = await fn(text, opts, { kind, calls });
    if (opts.json) return typeof out === 'string' ? out : JSON.stringify(out);
    out = typeof out === 'string' ? out : JSON.stringify(out);
    if (typeof opts.onText === 'function') {
      const parts = out.match(/[\s\S]{1,60}/g) || [out];
      let acc = '';
      for (const p of parts) { acc += p; opts.onText({ text: acc, delta: p }); await sleep(15); }
    }
    return { text: out, truncated: false, modelApplied: opts.model || null };
  };
  mock.register = (kind, fn) => { custom.set(kind, fn); };
  mock.unregister = (kind) => { custom.delete(kind); };
  mock.calls = calls;
  mock.kinds = K;
  mock.fail = {};
  window.__TR_SAMPLE_MOCK__ = mock;
})();
