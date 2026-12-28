<template>
  <AuthLayout>
    <h2 class="text-title text-ink mb-2">Join the team</h2>

    <Message v-if="error" severity="error" :closable="false" role="alert" data-testid="accept-error">
      {{ error }}
    </Message>

    <form v-if="!done" class="space-y-6" data-testid="accept-form" @submit.prevent="submit">
      <p class="text-body text-muted">
        You have been invited to an organization. Set a password to create your account, or
        <router-link to="/login">sign in</router-link> if you already have one.
      </p>

      <div class="space-y-2">
        <label for="accept-name" class="block text-body font-medium text-ink">
          Your name <span class="text-faint">(optional)</span>
        </label>
        <InputText id="accept-name" v-model="name" class="w-full" autocomplete="name" data-testid="accept-name" />
      </div>

      <div class="space-y-2">
        <label for="accept-password" class="block text-body font-medium text-ink">Password</label>
        <InputText
          id="accept-password"
          v-model="password"
          type="password"
          minlength="8"
          placeholder="At least 8 characters"
          class="w-full"
          autocomplete="new-password"
          data-testid="accept-password"
        />
      </div>

      <Button
        type="submit"
        size="large"
        class="w-full"
        :label="loading ? 'Joining…' : 'Accept invitation'"
        :loading="loading"
        data-testid="accept-submit"
      />
    </form>

    <p v-else class="text-body text-muted" data-testid="accept-done">
      You are in. Taking you to the dashboard…
    </p>
  </AuthLayout>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Button from 'primevue/button'
import InputText from 'primevue/inputtext'
import Message from 'primevue/message'
import AuthLayout from '@/layouts/AuthLayout.vue'
import { organizationService } from '@/services/organization'
import { setAccessToken } from '@/services/api'
import { useAuthStore } from '@/stores/auth.store'

const route = useRoute()
const router = useRouter()
const authStore = useAuthStore()

const name = ref('')
const password = ref('')
const loading = ref(false)
const error = ref<string | null>(null)
const done = ref(false)

async function submit() {
  loading.value = true
  error.value = null

  try {
    const token = route.params.token as string
    const result = await organizationService.acceptInvitation(token, password.value, name.value)

    // Accepting as a brand new account signs them straight in: they have just
    // proved they hold the invitation and chosen their own password. An
    // already-signed-in user gets no token back and is already authenticated.
    if (result.token && result.user) {
      setAccessToken(result.token)
      authStore.user = result.user
    }

    done.value = true
    await router.push('/dashboard')
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Could not accept the invitation'
  } finally {
    loading.value = false
  }
}
</script>
