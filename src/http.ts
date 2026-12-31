import { type Profile, type Obj, type Opt, ensure, unchanged, ident, loginVariable } from './config.js';
import { ensureSample } from './sample.js';
import { categorize } from './categories.js';

export class ApiError extends Error {
  constructor(
    public status: number,
    public action: string,
    message: string,
  ) {
    super(action + ' ' + (status ? 'HTTP ' + status : '') + ' ' + message);
  }
}
export class Api {
  constructor(
    readonly target: Profile,
    private token = '',
  ) {}
  async request(action: string, params: Obj = {}, body?: unknown, confirmedSchema?: string): Promise<any> {
    const p = this.target;
    const modifying = body !== undefined && action !== 'auth:signIn';
    if (modifying) {
      ensure(p.mode === 'sandbox', '只读环境禁止写入');
      // 页面配置与表结构写入分开。即使内部代码直接调用请求层，也需核对实际写入目标。
      if (
        !/^(?:desktopRoutes:(?:create|update|move)|uiSchemas:(?:insert|batchPatch|(?:insertAdjacent|remove)\/[\w-]+))$/.test(
          action,
        )
      ) {
        const fieldAction = /^collections\/([\w-]+)\/fields:(create|update)$/.exec(action);
        const name = action === 'collections:create' ? ident((body as Obj)?.name) : fieldAction?.[1];
        ensure(name && p.prefix && name.startsWith(p.prefix), '不支持的写入或目标表超出范围');
        const target = fieldAction
          ? name + '.' + ident(fieldAction[2] === 'create' ? (body as Obj)?.name : params.filterByTk)
          : name;
        ensure(confirmedSchema === target, '默认禁止建表或增改字段，缺少与目标匹配的 --confirm-schema');
      }
      unchanged(p);
    }
    return this.#send(action, params, body);
  }
  // 样例走单独的空表检查，不开放通用业务表写入。
  ensureSample(page: { route: Obj; schema: Obj }, o: Opt) {
    return ensureSample(this, page, o, (name, body) => {
      unchanged(this.target);
      return this.#send(ident(name) + ':create', {}, body);
    });
  }
  // 只允许更改分类名和增减分类关联，不向通用 request 放开 collections:update。
  categorize(cmd: string, o: Opt) {
    return categorize(this, cmd, o, async (step) => {
      const p = this.target;
      ensure(p.mode === 'sandbox' && p.prefix, '分类变更需要沙箱及表名前缀');
      unchanged(p);
      if (step.kind === 'create') return this.#send('collectionCategories:create', {}, { name: step.name });
      if (step.kind === 'rename') {
        ensure(/^[1-9]\d*$/.test(step.id), '分类 ID 无效');
        return this.#send('collectionCategories:update', { filterByTk: step.id }, { name: step.name });
      }
      ensure(
        step.kind === 'assign' &&
          step.tables.length &&
          step.tables.every((name) => ident(name).startsWith(p.prefix!)),
        '分类关联超出前缀范围',
      );
      ensure(
        step.ids.every((v) => /^[1-9]\d*$/.test(v) && Number.isSafeInteger(Number(v))),
        '分类 ID 无效',
      );
      return this.#send(
        'collections:update',
        { filterByTk: step.tables, whitelist: ['category'] },
        { category: step.ids.map(Number) },
      );
    });
  }
  async #send(action: string, params: Obj, body?: unknown): Promise<any> {
    const p = this.target;
    const modifying = body !== undefined && action !== 'auth:signIn';
    const u = new URL(p.url + p.api + action);
    ensure(
      u.origin === new URL(p.url).origin && !action.includes('..') && /^[\w:/-]+$/.test(action),
      '接口路径无效',
    );
    for (const [k, v] of Object.entries(params))
      if (v !== undefined) {
        const values = Array.isArray(v) ? v : [v];
        for (const item of values)
          u.searchParams.append(
            Array.isArray(v) ? k + '[]' : k,
            typeof item === 'object' ? JSON.stringify(item) : String(item),
          );
      }
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'X-Locale': 'zh-CN',
      'X-App': p.app,
    };
    if (p.role && action !== 'auth:signIn') headers['X-Role'] = p.role;
    if (this.token) headers.Authorization = 'Bearer ' + this.token;
    if (action === 'auth:signIn') headers['X-Authenticator'] = 'basic';
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    let r: Response, b: any;
    try {
      r = await fetch(u, {
        headers,
        method: body === undefined ? 'GET' : 'POST',
        redirect: 'error',
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(action.startsWith('uiSchemas:insert') ? 120000 : 20000),
      });
      b = await r.json().catch(() => null);
    } catch {
      throw new ApiError(
        0,
        action,
        modifying ? '网络异常，写入结果未知，请先回读，未自动重试' : '网络请求失败，请检查地址、网络和证书',
      );
    }
    if (!r.ok || b?.errors?.length)
      throw new ApiError(
        r.status,
        action,
        (
          {
            401:
              action === 'auth:signIn'
                ? '登录未通过，请核对账号和密码'
                : process.env[loginVariable(p)]
                  ? '临时凭据无效或已过期，请更新或清除 ' +
                    loginVariable(p) +
                    ' 后再运行 orchisky env check --env ' +
                    (p.authFrom || p.alias)
                  : '凭据无效或已过期，请运行 orchisky env login --env ' + (p.authFrom || p.alias),
            403: '角色没有所需权限',
            404: '目标不存在或未启用对应插件',
            409: '对象冲突，请先回读',
          } as Record<number, string>
        )[r.status] || '请求未成功，请核对参数和权限',
      );
    ensure(b && typeof b === 'object' && ('data' in b || modifying), '响应不是预期的 1.7 API 格式');
    return b.data;
  }
  async check(publicOnly = false) {
    const { version } = await this.request('app:getInfo');
    ensure(typeof version === 'string' && /^1\.7\./.test(version), '实例不属于已适配的 1.7 分支');
    if (publicOnly) return { version, authenticated: false };
    return { version, ...(await this.identity()) };
  }
  async identity() {
    const user = await this.request('auth:check');
    ensure(user?.id != null, '无法识别当前用户');
    if (this.target.authFrom)
      ensure(String(user.id) === this.target.authUserId, '登录来源的账号已变更，请核对原账号，已停止操作');
    const roles = Array.isArray(user.roles) ? user.roles.map((x: Obj) => x.name).filter(Boolean) : [];
    if (this.target.role && roles.length)
      ensure(roles.includes(this.target.role) || this.target.role === '__union__', '当前用户没有指定角色');
    return { authenticated: true, userId: String(user.id), roles };
  }
  async signIn(account: string, password: string) {
    ensure(account.length > 0 && password.length > 0, '账号与密码不能为空');
    const result = await this.request('auth:signIn', {}, { account, password });
    ensure(typeof result?.token === 'string' && result.token, '登录未返回 Token，请检查是否需要二次验证');
    return result.token as string;
  }
  async collection(name: string) {
    const r = await this.request('collections:get', { filterByTk: ident(name), appends: ['fields'] });
    ensure(r?.name === name && Array.isArray(r.fields), '数据表不存在或未返回字段');
    return r;
  }
  routes(filter: Obj) {
    return this.request('desktopRoutes:list', { filter, appends: ['children'], pageSize: 100 });
  }
  async route(uid: string) {
    const list = await this.routes({ schemaUid: ident(uid, '页面标识') });
    ensure(
      Array.isArray(list) && list.length === 1 && list[0].type === 'page' && list[0].schemaUid === uid,
      '未找到唯一的桌面页面',
    );
    return list[0];
  }
  async schema(uid: string) {
    const schema = await this.request('uiSchemas:getJsonSchema/' + ident(uid), { includeAsyncNode: true });
    ensure(schema?.['x-uid'] === uid, '未找到页面配置，可能只创建了路由');
    return schema;
  }
  async plugins(all = false) {
    const items = await this.request('pm:listEnabled');
    ensure(Array.isArray(items), '插件清单格式异常');
    return items
      .map((x) => x.packageName || x.name)
      .filter(
        (s: string) =>
          typeof s === 'string' &&
          (all ||
            /high-performance-table|plugin-block-table|action-import|action-export|custom-xlsx|field-sequence|file-manager|data-visualization/.test(
              s,
            )),
      );
  }
}
