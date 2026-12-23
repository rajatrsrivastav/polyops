import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { QueryClientProvider } from '@tanstack/react-query';
import { SessionProvider, queryClient, useSession } from '../lib/session';
import { colors } from '../components/theme';

function SessionStack() {
  const { user, loading } = useSession();
  return (
    <Stack
      screenOptions={{
        headerStyle: { backgroundColor: colors.paper },
        headerTintColor: colors.ink,
        headerShadowVisible: false,
        animation: 'none',
      }}
    >
      <Stack.Protected guard={!user} redirectTo="/(staff)">
        <Stack.Screen name="sign-in" options={{ headerShown: false }} />
      </Stack.Protected>
      <Stack.Protected guard={loading || Boolean(user)} redirectTo="/sign-in">
        <Stack.Screen name="(staff)" options={{ headerShown: false }} />
      </Stack.Protected>
    </Stack>
  );
}

export default function RootLayout() {
  return (
    <QueryClientProvider client={queryClient}>
      <SessionProvider>
        <StatusBar style="dark" />
        <SessionStack />
      </SessionProvider>
    </QueryClientProvider>
  );
}
