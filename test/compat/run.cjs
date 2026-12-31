/** 本地兼容实验。先锁定内存 SQLite，禁止从项目开发环境读取连接。 */
process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
for (const key of Object.keys(process.env)) {
  if (
    /^(DB_|APP_|REDIS_|NB_|CLUSTER_|PROXY_|NOCOBASE_|MYSQL_|OPS_GUARD_|PUBSUB_|CACHE_|LOGGER_)/i.test(key) &&
    !['DB_DIALECT', 'DB_STORAGE'].includes(key)
  )
    delete process.env[key];
}
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const { randomBytes } = require('node:crypto');

const { createRequire } = require('node:module');
assert.ok(process.argv[2], '传入本机 1.7.20 源码目录');
const root = path.resolve(process.argv[2]);
const modules = path.join(root, 'node_modules');
const version = require(path.join(root, 'lerna.json')).version;
assert.equal(version, '1.7.20', '此实验仅针对 1.7.20 的接口和测试基座');
assert.equal(require(path.join(root, 'packages/core/server/package.json')).version, version);

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'material17-'));
process.chdir(work);
Object.assign(process.env, {
  NODE_PATH: modules,
  NODE_MODULES_PATH: modules,
  APP_KEY: randomBytes(32).toString('hex'),
  APP_ENV: 'test',
  NODE_ENV: 'test',
  API_BASE_PATH: '/api/',

  PLUGIN_PACKAGE_PREFIX: '@nocobase/plugin-,@nocobase/plugin-sample-,@nocobase/preset-',
  APP_LANG: 'en-US',
  LOGGER_LEVEL: 'error',
  LOGGER_TRANSPORT: 'file',
  NB_CLI_ROOT: path.resolve('cli'),
  NB_SKIP_STARTUP_UPDATE: '1',
  NB_CLI_LOG_DISABLED: '1',
  NO_PROXY: '127.0.0.1,localhost',
  SOCKET_PATH: path.resolve('storage/gateway.sock'),
  LOGGER_BASE_PATH: 'storage/logs',
  PLUGIN_STORAGE_PATH: path.resolve('storage/plugins'),
  APP_PUBLIC_PATH: '/',
  PLUGIN_STATICS_PATH: '/static/plugins/',
  CACHE_DEFAULT_STORE: 'memory',
  WS_PATH: '/ws',
  LOCAL_STORAGE_DEST: 'storage/uploads',
  APP_SERVER_BASE_URL: '',
});
// 只在本次 Node 子进程加载工作区 TS 源码。跳过项目命令入口和 .env 加载。
const fromWorkspace = createRequire(path.join(root, 'package.json'));
const swc = fromWorkspace('@swc/core');
require.extensions['.ts'] = require.extensions['.tsx'] = (mod, file) => {
  const src = fs.readFileSync(file, 'utf8');
  const { code } = swc.transformSync(src, {
    filename: file,
    module: { type: 'commonjs' },
    jsc: {
      target: 'es2022',
      parser: { syntax: 'typescript', tsx: file.endsWith('.tsx'), decorators: true },
      transform: { legacyDecorator: true },
    },
  });
  mod._compile(code, file);
};
const paths = require(path.join(root, 'tsconfig.paths.json')).compilerOptions.paths;
fromWorkspace('tsconfig-paths').register({ baseUrl: root, paths });
const { mockServer } = fromWorkspace('@nocobase/test');

const plugins = [
  'error-handler',
  'field-sort',
  'field-sequence',
  'file-manager',
  'users',
  'auth',
  'acl',
  'api-keys',
  'collection-tree',
  'data-source-manager',
  'system-settings',
  'ui-schema-storage',
  'data-source-main',
  'client',
  'action-import',
  'action-import-pro',
  'action-export',
  'action-export-pro',
  '@orchisky/plugin-block-table',
  '@orchisky/plugin-high-performance-table',
];
const checkDb = (app) => {
  assert.equal(app.db.options.dialect, 'sqlite');
  assert.equal(app.db.options.storage, ':memory:');
};
async function main() {
  await require('./formily.cjs')(fromWorkspace);
  const app = mockServer({
    acl: true,
    registerActions: true,
    resourcer: { prefix: '/api' },
    database: { dialect: 'sqlite', storage: ':memory:', logging: false },
    plugins,
  });
  try {
    checkDb(app);
    await app.install();
    await app.load();
    checkDb(app);
    await app.version.update(version);
    await app.start();
    checkDb(app);
    const user = await app.db.getRepository('users').findOne({ appends: ['roles'] });
    const agent = await app.agent().login(user, 'admin');
    console.log('已启动隔离应用');

    const cliRoot = path.resolve(__dirname, '../..');
    const response = await agent
      .resource('apiKeys')
      .create({ values: { name: 'temporary', role: { name: 'admin' }, expiresIn: 1800 } });
    assert.equal(response.status, 200);
    const token = response.body.data.token;
    assert.ok(token);
    for (const name of plugins)
      await app.db.getRepository('applicationPlugins').firstOrCreate({
        filterKeys: ['name'],
        values: {
          name,
          packageName: name.startsWith('@') ? name : '@nocobase/plugin-' + name,
          version,
          enabled: true,
          installed: true,
          builtIn: true,
        },
      });
    const parent = await agent.post('/api/desktopRoutes:create').send({ type: 'group', title: '隔离测试' });
    assert.equal(parent.status, 200);
    const parentId = parent.body.data.id;
    const server = require('node:http').createServer(app.callback());
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const url = 'http://127.0.0.1:' + server.address().port;
    const env = { ...process.env, ORCHISKY_HOME: work, ORCHISKY_TOKEN_A: token };
    delete env.NODE_PATH;
    async function cli(cmd, ...extra) {
      const args = ['dist/cli.js', ...cmd.split(' '), '--env', 'a', '--json', ...extra];
      const report = await new Promise((resolve) =>
        require('node:child_process').execFile(
          process.execPath,
          args,
          { cwd: cliRoot, windowsHide: true, env },
          (e, out, err) => resolve([e, out, err]),
        ),
      );
      if (report[0]) throw Error(cmd + ' ' + report[2].replaceAll(token, '[hidden]').slice(-450));
      const result = JSON.parse(report[1]);
      console.log(
        cmd.split(' --')[0],
        result.result?.status || result.result?.valid || result.version || 'ok',
      );
      return result.result || result;
    }
    try {
      await cli('env add --url ' + url + ' --mode sandbox --root ' + parentId + ' --prefix t_ai_test_');
      const check = await cli('env check');
      console.log(check.plugins);
      await require('./suite.cjs')({ cli, cliRoot, env, agent, parentId, url, work, app });
    } finally {
      server.close();
    }
  } finally {
    await app.destroy();
  }
}
main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e.stack.slice(0, 690));
    process.exit(1);
  });
