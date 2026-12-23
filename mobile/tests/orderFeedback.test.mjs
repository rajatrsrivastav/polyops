import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import * as jsxRuntime from 'react/jsx-runtime';
import { InfiniteQueryObserver, QueryClient } from '@tanstack/react-query';
import ts from 'typescript';
import { ApiError, readApiResponse, withRequestTimeout } from '../src/lib/bearerFetch.ts';

function loadScreenExports(file, mocks) {
  const source = readFileSync(new URL(file, import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports = {};
  new Function('require', 'exports', compiled)(name => name === 'react/jsx-runtime' ? jsxRuntime : mocks[name], exports);
  return exports;
}

function loadScreen(file, mocks) {
  return loadScreenExports(file, mocks).default;
}

test('AC55: order confirmation caches the POST response before navigating', async () => {
  const events = [];
  let mutation;
  let order = {};
  const mocks = {
    react: { useRef: value => ({ current: value }), useState: value => [value] },
    'react-native': { View: 'View', Text: 'Text', Pressable: 'Pressable' },
    'expo-router': { router: { replace: route => events.push(['navigate', route]) } },
    'expo-crypto': {},
    '@tanstack/react-query': {
      useMutation: options => { mutation = options; return {}; },
      useQueryClient: () => ({
        invalidateQueries: async () => {},
        setQueryData: (key, data) => events.push(['cache', key, data]),
      }),
    },
    '../../../lib/api': { api: async () => order },
    '../../../lib/bearerFetch': { ApiError },
    '../../../components/ui': { Screen: 'Screen', Button: 'Button', PageIntro: 'Intro', ErrorNotice: 'ErrorNotice', styles: {} },
    '../../../features/admin/Controls': { Field: 'Field' },
    '../../../features/admin/data': { useMaterials: () => ({}), money: String },
  };
  loadScreen('../src/app/(staff)/admin/newOrder.tsx', mocks)();
  await assert.rejects(mutation.mutationFn({ body: {}, key: 'test' }), /order reference/);
  order = { _id: 'order-id', code: 'PO-0003' };
  mutation.onSuccess(await mutation.mutationFn({ body: {}, key: 'test' }));
  assert.deepEqual(events, [
    ['cache', ['orders', 'order-id'], order],
    ['navigate', { pathname: '/orders/[id]', params: { id: 'order-id', created: '1' } }],
  ]);
});

test('AC56: a stalled response body cannot outlive the request deadline', async () => {
  let requestSignal;
  await assert.rejects(withRequestTimeout(async signal => {
    requestSignal = signal;
    return readApiResponse(new Response(new ReadableStream({})));
  }, 10), /took too long/);
  assert.equal(requestSignal.aborted, true);
  await assert.rejects(
    withRequestTimeout(() => readApiResponse(Response.json({
      error: { code: 'INSUFFICIENT_STOCK', message: 'Insufficient stock' },
    }, { status: 409 })), 100),
    error => error instanceof ApiError && error.status === 409,
  );
});

test('AC57: Desk joins a background request and an idle pull fetches fresh orders', async () => {
  const states = [];
  const refs = [];
  let stateIndex = 0;
  let refIndex = 0;
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  const requests = [];
  let observer;
  let unsubscribe;
  const Desk = loadScreen('../src/app/(staff)/index.tsx', {
    react: {
      memo: component => component,
      useCallback: callback => callback,
      useState: value => {
        const index = stateIndex++;
        states[index] ??= value;
        return [states[index], next => { states[index] = next; }];
      },
      useRef: value => refs[refIndex++] ?? (refs[refIndex - 1] = { current: value }),
    },
    'react-native': {
      FlatList: 'FlatList', KeyboardAvoidingView: 'Avoid', Pressable: 'Pressable',
      ScrollView: 'ScrollView', Text: 'Text', TextInput: 'TextInput', View: 'View',
      StyleSheet: { create: styles => styles }, Platform: { OS: 'ios' },
    },
    'react-native-safe-area-context': { SafeAreaView: 'SafeArea' },
    'expo-router': { router: {} },
    '@tanstack/react-query': {
      useQuery: () => ({ data: { role: 'owner' } }),
      useInfiniteQuery: options => {
        if (!observer) {
          client.setQueryData(options.queryKey, {
            pages: [{ items: [], total: 0, limit: 12, page: 1 }], pageParams: [1],
          });
          observer = new InfiniteQueryObserver(client, options);
          unsubscribe = observer.subscribe(() => {});
        }
        return observer.getCurrentResult();
      },
    },
    '../../lib/api': {
      api: path => new Promise((resolve, reject) => { requests.push({ path, resolve, reject }); }),
    },
    '../../components/ui': { ErrorNotice: 'ErrorNotice', Loading: 'Loading' },
    '../../components/inventory': { SearchBox: 'SearchBox' },
    '../../features/admin/data': {},
    '../../features/desk/DeskIcon': { DeskIcon: 'Icon' },
    '../../components/theme': { colors: {} },
    '../../features/desk/orderDisplay': { statusInfo: {} },
  });
  function list() {
    stateIndex = 0;
    refIndex = 0;
    return Desk().props.children.props.children.props;
  }
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const page = items => ({ items, total: items.length, limit: 12, page: 1 });
  try {
    assert.equal(list().refreshing, false);
    assert.equal(requests.length, 0);
    const background = observer.refetch();
    assert.equal(list().refreshing, false);
    list().onRefresh();
    list().onRefresh();
    assert.equal(list().refreshing, true);
    assert.equal(requests.length, 1);
    requests[0].resolve(page([]));
    await background;
    await flush();
    assert.equal(list().refreshing, false);

    list().onRefresh();
    assert.equal(requests.length, 2);
    assert.equal(requests[1].path, '/orders?page=1&limit=12&q=');
    assert.equal(list().refreshing, true);
    const fresh = { _id: 'fresh-order', code: 'PO-0100' };
    requests[1].resolve(page([fresh]));
    await flush();
    assert.deepEqual(list().data, [fresh]);
    assert.equal(list().refreshing, false);

    list().onRefresh();
    assert.equal(requests.length, 3);
    requests[2].reject(new Error('Fixture connection lost'));
    await flush();
    assert.equal(list().refreshing, false);
    assert.deepEqual(list().data, [fresh]);
    assert.match(observer.getCurrentResult().error.message, /Fixture connection lost/);
  } finally {
    unsubscribe?.();
    client.clear();
  }
});

test('AC58: Create shows blank-mobile feedback by the button and only submits a valid draft once', () => {
  const states = ['Cancel draft', '', 'other', false, [{
    material: { _id: 'pp-black', sku: 'PP-BLACK', name: 'PP Black', pricePaise: 13500 }, quantity: '1',
  }], null];
  const refs = [];
  const submissions = [];
  let stateIndex = 0;
  let refIndex = 0;
  let dismissals = 0;
  let pending = false;
  let error = null;
  const native = {
    View: 'View', Text: 'Text', Pressable: 'Pressable', ScrollView: 'ScrollView',
    KeyboardAvoidingView: 'KeyboardAvoidingView', Platform: { OS: 'ios' },
    StyleSheet: { create: styles => styles }, Keyboard: { dismiss: () => { dismissals++; } },
  };
  const ui = loadScreenExports('../src/components/ui.tsx', {
    'react-native': native,
    'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
    './theme': { colors: {} },
  });
  const NewOrder = loadScreen('../src/app/(staff)/admin/newOrder.tsx', {
    react: {
      useState: () => {
        const index = stateIndex++;
        return [states[index], value => { states[index] = value; }];
      },
      useRef: value => {
        const index = refIndex++;
        return refs[index] ?? (refs[index] = { current: value });
      },
    },
    'react-native': native,
    'expo-router': {},
    'expo-crypto': { randomUUID: () => 'local-test-idempotency-key' },
    '@tanstack/react-query': {
      useMutation: () => ({
        isPending: pending, error,
        mutate: input => { submissions.push(input); pending = true; },
      }),
      useQueryClient: () => ({}),
    },
    '../../../lib/api': {},
    '../../../lib/bearerFetch': { ApiError },
    '../../../components/ui': ui,
    '../../../features/admin/Controls': { Field: 'Field' },
    '../../../features/admin/data': { useMaterials: () => ({}), money: String },
  });

  function controls() {
    stateIndex = 0;
    refIndex = 0;
    const screen = ui.Screen(NewOrder().props);
    assert.equal(screen.props.children.type, 'KeyboardAvoidingView');
    assert.equal(screen.props.children.props.behavior, 'padding');
    const [scroll, footer] = screen.props.children.props.children;
    assert.equal(scroll.type, 'ScrollView');
    assert.equal(scroll.props.keyboardShouldPersistTaps, 'handled');
    const children = footer.props.children.props.children;
    return { alert: ui.ErrorNotice(children[0].props), button: ui.Button(children.at(-1).props) };
  }

  const first = controls().button;
  assert.equal(first.type, 'Pressable');
  assert.equal(first.props.disabled, false);
  first.props.onPress();
  assert.equal(dismissals, 1);
  assert.deepEqual(submissions, []);
  assert.equal(controls().alert.props.accessibilityRole, 'alert');
  assert.match(controls().alert.props.children, /Buyer mobile number is required/);

  states[1] = '9999999999';
  const valid = controls().button;
  valid.props.onPress();
  valid.props.onPress();
  assert.equal(submissions.length, 1);
  assert.deepEqual(submissions[0].body, {
    customerName: 'Cancel draft', customerPhone: '9999999999', channel: 'other',
    items: [{ productId: 'pp-black', qty: 1 }],
  });
  assert.equal(controls().button.props.disabled, true);
  assert.equal(controls().button.props.accessibilityLabel, 'Creating order…');
  pending = false;
  error = new Error('The factory API took too long to respond.');
  assert.match(controls().alert.props.children, /took too long/);
});
