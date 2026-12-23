import { Redirect, Stack, router } from 'expo-router';
import { Pressable, Text } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { api, type FactoryProfile } from '../../../lib/api';
import { Button, colors, ErrorNotice, Loading, Screen } from '../../../components/ui';

export default function AdminLayout() {
  const profile = useQuery({ queryKey: ['me'], queryFn: () => api<FactoryProfile>('/me') });
  if (profile.isPending) return <Screen top><Loading /></Screen>;
  if (profile.error) return (
    <Screen top>
      <ErrorNotice error={profile.error} />
      <Button title="Retry" onPress={() => void profile.refetch()} />
    </Screen>
  );
  if (profile.data?.role !== 'owner') return <Redirect href="/(staff)" />;

  return (
    <Stack screenOptions={{
      headerStyle: { backgroundColor: colors.paper },
      headerTintColor: colors.ink,
      headerShadowVisible: false,
      headerLeft: () => (
        <Pressable accessibilityRole="button" accessibilityLabel="Back" hitSlop={12} onPress={() => {
          if (router.canGoBack()) router.back();
          else router.replace('/(staff)');
        }}>
          <Text style={{ color: colors.ink, fontSize: 16 }}>Back</Text>
        </Pressable>
      ),
    }}>
      <Stack.Screen name="materials" options={{ title: 'Material catalog' }} />
      <Stack.Screen name="newOrder" options={{ title: 'New buyer order' }} />
      <Stack.Screen name="reports" options={{ title: 'Operations reports' }} />
      <Stack.Screen name="brief" options={{ title: 'Weekly brief' }} />
    </Stack>
  );
}
