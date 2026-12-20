import { ref } from 'vue'

export const newChatRequest = ref(0)

export function requestNewChat() {
  newChatRequest.value += 1
}
