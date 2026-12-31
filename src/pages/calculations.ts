import { type Obj, ident, ensure } from '../config.js';
import { field, guardModel } from '../tree.js';
import { label } from '../factory.js';
import type { Api } from '../http.js';

// 仅允许经类型和字段校验的内建运算。蓝图不能传函数、模板或任意脚本。
export async function calculated(api: Api, m: Obj, out: Obj, spec: Obj, line: boolean) {
  const names: string[] = [];
  const keys = (list: string) => {
    ensure(
      Object.keys(spec).every((k) => ('kind ' + list).split(' ').includes(k)),
      '计算配置含未知属性',
    );
  };
  const number = (f: Obj) => ['integer', 'decimal'].includes(f.interface);
  const col = (model: Obj, name: string) => {
    const f = field(model, ident(name));
    ensure(
      f.uiSchema?.['x-display'] !== 'hidden' && !['password', 'token', 'attachment'].includes(f.interface),
      '引用字段不能用于计算',
    );
    return f;
  };
  const source = (name: string) => {
    const f = col(m, name);
    ensure(f.name !== out.name, '计算不能依赖自身');
    names.push((line ? '.' : '') + name);
    return f;
  };
  const choice = (f: Obj, v: string) => {
    ensure(
      f.interface === 'select' && f.uiSchema?.enum?.some((it: Obj) => it.value === v),
      '计算结果需要有效单选项',
    );
    return JSON.stringify(label(v));
  };
  let value: string, when: string | undefined;
  if (spec.kind === 'product') {
    keys('quantity price');
    ensure(
      source(spec.quantity).interface === 'integer' &&
        number(source(spec.price)) &&
        out.interface === 'decimal',
      '金额计算需要整数数量和数值单价',
    );
    value =
      '((q,p)=>[q,p].every(v=>v!=null && v!=="" && Number.isFinite(+v)) ? Number((Math.round(+p*100)*Number(q)/100).toFixed(2)) : null)($deps[0],$deps[1])';
  } else if (spec.kind === 'year') {
    keys('date');
    ensure(source(spec.date).interface === 'date' && out.interface === 'integer', '年份需要日期和整数');
    value = '$deps[0] ? Number(String($deps[0]).slice(0,4)) : null';
  } else if (spec.kind === 'distinct' || spec.kind === 'verdict') {
    keys(spec.kind === 'distinct' ? 'lines field' : 'lines field pass fail');
    const rel = source(spec.lines);
    ensure(!line && rel.type === 'hasMany', '汇总需要单头的一对多明细');
    guardModel(api.target, rel.target);
    const item = col(await api.collection(rel.target), spec.field);
    const ref = 'row?.[' + JSON.stringify(item.name) + ']';
    when = '{{ Array.isArray($deps[0]) }}';
    if (spec.kind === 'distinct') {
      ensure(
        item.type === 'belongsTo' && (item.targetKey || 'id') === 'id' && out.interface === 'integer',
        '按关联去重需要多对一和整数',
      );
      value = 'new Set($deps[0].map(row=>' + ref + '?.id).filter(v=>v!=null).map(v=>String(v))).size';
    } else {
      ensure(spec.pass !== spec.fail, '通过和未通过的值不能相同');
      const yes = choice(item, spec.pass),
        no = choice(item, spec.fail);
      choice(out, spec.pass);
      choice(out, spec.fail);
      value =
        '$deps[0].some(row=>' +
        ref +
        '===' +
        no +
        ') ? ' +
        no +
        ' : $deps[0].length && $deps[0].every(row=>' +
        ref +
        '===' +
        yes +
        ') ? ' +
        yes +
        ' : null';
    }
  } else if (spec.kind === 'measurement') {
    keys('rule method limit indicated measured extra manual modes pass fail output reverseKeys guide key');
    const rule = source(spec.rule);
    ensure(
      line &&
        rule.type === 'belongsTo' &&
        number(source(spec.indicated)) &&
        number(source(spec.measured)) &&
        number(source(spec.extra)),
      '实测计算需要规则关联和三项数值输入',
    );
    guardModel(api.target, rule.target);
    const model = await api.collection(rule.target);
    const method = col(model, spec.method),
      limit = col(model, spec.limit),
      guide = col(model, spec.guide);
    ensure(
      guide.type === 'belongsTo' && number(limit) && method.interface === 'select',
      '实测规则需要版本关联、单选算法和数值限值',
    );
    guardModel(api.target, guide.target);
    const key = col(await api.collection(guide.target), spec.key);
    ensure(
      key.interface === 'input' && Array.isArray(spec.reverseKeys) && spec.reverseKeys.length <= 32,
      '差值反向条件需要版本标识和枚举清单',
    );
    const reverse = JSON.stringify(spec.reverseKeys.map((k: string) => label(k)));
    const modes = Object.fromEntries(
      Object.entries<string>(spec.modes).map(([name, kind]) => {
        choice(method, name);
        ensure(
          ['ratio', 'difference', 'scale', 'resolution', 'voltage', 'manual'].includes(kind),
          '未支持的实测算法',
        );
        return [name, kind];
      }),
    );
    const manual = source(spec.manual),
      yes = choice(manual, spec.pass),
      no = choice(manual, spec.fail);
    ensure(
      spec.pass !== spec.fail && method.uiSchema.enum.every((v: Obj) => Object.hasOwn(modes, v.value)),
      '实测算法或判定选项不全',
    );
    if (spec.output === 'result') {
      choice(out, spec.pass);
      choice(out, spec.fail);
    } else ensure(spec.output === 'delta' && out.interface === 'decimal', '计算结果只支持判定或差异值');
    // H 值按允差归一化。判定使用原始误差值，仅消除机器精度内的边界偏差。
    const result = spec.output === 'result';
    value = `((rule,a,b,extra,manual)=>{
      const numeric=v=>v!=null&&String(v).trim()!==""&&Number.isFinite(Number(v));
      if(!rule||!numeric(a)||!numeric(b))return null;
      const mode=(${JSON.stringify(modes)})[rule[${JSON.stringify(method.name)}]];
      if(!mode)return null;
      if(mode==="manual")return ${result ? 'manual||null' : 'null'};
      let limit=Number(rule[${JSON.stringify(limit.name)}]);
      if(!Number.isFinite(limit)||limit<=0)return null;
      if(mode==="scale"||mode==="resolution"){
        if(!numeric(extra)||+extra<=0)return null;
        limit=mode==="scale"?limit*Number(extra)/100:limit+Number(extra);
      }
      if(mode==="voltage")limit=Math.abs(a)*limit/100+5;
      if(!(limit>0)||!Number.isFinite(limit))return null;
      const error=Math.abs(a-b);
      const reverse=${reverse}.includes(rule[${JSON.stringify(guide.name)}]?.[${JSON.stringify(key.name)}]);
      const delta=mode==="difference"||mode==="voltage"?(reverse?a-b:b-a):error/limit;
      const tolerance=Math.min(limit*1e-10,Number.EPSILON*Math.max(1,Math.abs(a),Math.abs(b))*2);
      return ${result ? 'error<=limit+tolerance?' + yes + ':' + no : 'Number(delta.toPrecision(9))'};
    })($deps[0],$deps[1],$deps[2],$deps[3],$deps[4])`.replace(/\s*\n\s*/g, ' ');
  } else if (spec.kind === 'snapshot') {
    keys('source fields');
    const rel = source(spec.source);
    ensure(
      out.interface === 'json' &&
        rel.type === 'belongsTo' &&
        Array.isArray(spec.fields) &&
        spec.fields.length > 0 &&
        spec.fields.length <= 32,
      '快照需要关联来源和已声明的普通字段',
    );
    guardModel(api.target, rel.target);
    const target = await api.collection(rel.target);
    const entries = spec.fields.map((name: string) => {
      const f = col(target, name);
      ensure(
        !f.target &&
          [
            'input',
            'textarea',
            'integer',
            'decimal',
            'date',
            'datetime',
            'sequence',
            'select',
            'updatedAt',
          ].includes(f.interface),
        '快照仅支持可见普通字段',
      );
      const key = JSON.stringify(f.name);
      return key + ': $deps[0][' + key + ']';
    });
    const query = JSON.stringify(names[0]);
    when =
      '{{ ($deps[0]?.id && $self.value == null) || ' +
      (line ? '$self' : '$form') +
      '.query(' +
      query +
      ').get("modified") }}';
    value = '$deps[0]?.id ? ({id:$deps[0].id,' + entries.join(',') + '}) : null';
  } else {
    throw new Error('不支持的计算类型');
  }
  return { dependencies: names, ...(when && { when }), fulfill: { state: { value: '{{ ' + value + ' }}' } } };
}
