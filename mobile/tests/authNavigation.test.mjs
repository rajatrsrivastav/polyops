import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { Children, createElement, Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as jsxRuntime from 'react/jsx-runtime';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const fromRouter = createRequire(require.resolve('expo-router'));
const { getRoutes } = fromRouter('./getRoutes');
const { getNavigationConfig } = fromRouter('./getLinkingConfig');
const { getStateFromPath } = fromRouter('./fork/getStateFromPath');
const { getNavigateAction } = fromRouter('./global-state/getNavigationAction');
const { getRouteInfoFromState } = fromRouter('./global-state/getRouteInfoFromState');
const { GuardContextProvider, useGuardRedirect } = fromRouter('./layouts/GuardContext');
const { createInitialState } = fromRouter('./react-navigation/core/createInitialState');
const { StackRouter } = fromRouter('./react-navigation/routers/StackRouter');

const app = new URL('../src/app/', import.meta.url);
const modules = () => ({ default: () => null });
modules.keys = () => readdirSync(app, { recursive: true })
  .filter(file => file.endsWith('.tsx'))
  .map(file => './' + file);
const routeNode = getRoutes(modules, { platform: 'ios' });
const config = getNavigationConfig(routeNode, false, {});
const routeNames = Object.keys(config.screens.__root.screens);
const router = StackRouter({});
const options = { routeParamList: {}, routeGetIdList: {} };

function guardConfiguration(session) {
  let declarations;
  const Stack = ({ children }) => { declarations = Children.toArray(children); return null; };
  Stack.Protected = () => null;
  Stack.Screen = () => null;
  const mocks = {
    'expo-router': { Stack },
    'expo-status-bar': { StatusBar: () => null },
    '@tanstack/react-query': { QueryClientProvider: ({ children }) => children },
    '../lib/session': { SessionProvider: Fragment, useSession: () => session },
    '../components/theme': { colors: {} },
    'react/jsx-runtime': jsxRuntime,
  };
  const compiled = ts.transpileModule(readFileSync(new URL('_layout.tsx', app), 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports = {};
  new Function('require', 'exports', compiled)(name => mocks[name], exports);
  renderToStaticMarkup(createElement(exports.default));
  return new Map(declarations
    .filter(({ props }) => !props.guard)
    .map(({ props }) => [props.children.props.name, props.redirectTo]));
}

function guardRedirect(guardedRedirects, route) {
  let href;
  function ReadRedirect() {
    href = useGuardRedirect(route);
    return null;
  }
  renderToStaticMarkup(createElement(GuardContextProvider, { node: routeNode, guardedRedirects },
    createElement(ReadRedirect)));
  return href;
}

function apply(state, action) {
  const result = router.getStateForAction(state, action, options);
  assert.ok(result.state, 'stack handled the transition');
  return result.state;
}

function navigationState(state) {
  const container = createInitialState({ routeNames: ['__root'] });
  container.routes[0].state = state;
  return container;
}

function followGuard(state, guards) {
  // Native stack removes inactive guarded entries before Redirect replaces the focused route.
  state = apply(state, { type: 'REMOVE_ROUTES', payload: { routeNames: [...guards.keys()] } });
  const href = guardRedirect(guards, state.routes[state.index].name);
  assert.equal(typeof href, 'string');
  const navigation = getNavigateAction(href, {}, {
    linking: { config, getStateFromPath },
    routeNode,
    registry: new Map([[state.key, { reduce: (current, action) => router.getStateForAction(current, action, options) }]]),
  }, 'REPLACE', false, undefined, undefined, navigationState(state));
  assert.equal(navigation.status, 'action');
  return apply(state, navigation.action);
}

test('AC51: the installed router leaves the authenticated stack on sign-out from More', () => {
  const start = getStateFromPath('/(staff)/more', config).routes[0].state.routes[0];
  assert.equal(start.state.routes[0].name, 'more');
  let state = createInitialState({ routeNames, initialRouteName: start.name });
  state.routes[0].state = {
    ...createInitialState({ routeNames: ['index', 'more'], initialRouteName: 'more' }),
    type: 'stack',
  };
  const signedOut = guardConfiguration({ user: null, loading: false });
  state = followGuard(state, signedOut);
  assert.deepEqual(state.routes.map(route => route.name), ['sign-in']);
  assert.equal(getRouteInfoFromState(navigationState(state)).pathname, '/sign-in');
  assert.equal(guardRedirect(signedOut, 'sign-in'), undefined);
  assert.equal(apply(state, { type: 'REMOVE_ROUTES', payload: { routeNames: ['(staff)'] } }), state);
  assert.equal(router.getStateForAction(state, { type: 'GO_BACK' }, options).state, undefined);

  const signedIn = guardConfiguration({ user: { id: 'signed-in' }, loading: false });
  state = followGuard(state, signedIn);
  assert.deepEqual(state.routes.map(route => route.name), ['(staff)']);
  assert.equal(state.routes[0].state.routes[0].name, 'index');
  assert.equal(guardRedirect(signedIn, '(staff)'), undefined);
  assert.equal(guardRedirect(guardConfiguration({ user: null, loading: true }), '(staff)'), undefined);
  assert.equal(getStateFromPath('/', config).routes[0].state.routes[0].name, '(staff)');
});

test('AC59: Dispatch details inherits a readable back title from the hidden Desk header', () => {
  const { getHeaderTitle } = fromRouter('./react-navigation/elements/Header/getHeaderTitle');
  const Stack = () => null;
  Stack.Screen = () => null;
  const mocks = {
    'react-native': { View: 'View' },
    '../../features/desk/FactoryDock': {},
    'expo-router': { Stack },
    '@tanstack/react-query': { useQuery: () => ({ data: { role: 'staff' } }) },
    '../../lib/api': {},
    '../../lib/session': { useSession: () => ({ user: { id: 'signed-in' }, loading: false }) },
    '../../components/ui': { colors: {} },
    'react/jsx-runtime': jsxRuntime,
  };
  const compiled = ts.transpileModule(readFileSync(new URL('(staff)/_layout.tsx', app), 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports = {};
  new Function('require', 'exports', compiled)(name => mocks[name], exports);
  const [stack] = exports.default().props.children;
  const screens = Children.toArray(stack.props.children).map(({ props }) => props);
  const desk = screens.find(({ name }) => name === 'index');
  const details = screens.find(({ name }) => name === 'orders/[id]');

  assert.equal(desk.options.headerShown, false);
  assert.equal(details.options.headerBackTitle ?? getHeaderTitle(desk.options, desk.name), 'Desk');
});
