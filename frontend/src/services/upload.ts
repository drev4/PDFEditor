import { authService } from './auth'
import { ApiError, refreshSession } from './api'
import type { FieldType } from '@/stores/formFields.store'

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3000/api'

export interface ExtractedField {
  type: FieldType
  name: string
  label: string
  required: boolean
  position: {
    x: number
    y: number
    width: number
    height: number
    page: number
  }
  options?: string[]
  validation?: {
    minLength?: number
    maxLength?: number
    pattern?: string
  }
}

export interface UploadResponse {
  url: string
  filename: string
  size: number
  fields: ExtractedField[]
}

export interface UploadProgress {
  loaded: number
  total: number
  percentage: number
}

export const uploadService = {
  async uploadPDF(
    file: File,
    onProgress?: (progress: UploadProgress) => void
  ): Promise<UploadResponse> {
    if (file.type !== 'application/pdf') {
      throw new ApiError(400, 'Only PDF files are allowed')
    }

    const maxSize = 10 * 1024 * 1024
    if (file.size > maxSize) {
      throw new ApiError(400, 'File size must be less than 10MB')
    }

    try {
      return await sendPDF(file, onProgress)
    } catch (error) {
      // The access token lives 15 minutes and an editing session does not. This
      // call bypasses `request()` in api.ts, so it has to do its own refresh and
      // replay — once, like the other two paths. The `File` is still in memory,
      // so the body can be sent again.
      if (error instanceof ApiError && error.status === 401 && (await refreshSession())) {
        return sendPDF(file, onProgress)
      }
      throw error
    }
  }
}

function sendPDF(
  file: File,
  onProgress?: (progress: UploadProgress) => void
): Promise<UploadResponse> {
  const formData = new FormData()
  formData.append('pdf', file)

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()

    if (onProgress) {
      xhr.upload.addEventListener('progress', (e) => {
        if (e.lengthComputable) {
          onProgress({
            loaded: e.loaded,
            total: e.total,
            percentage: Math.round((e.loaded / e.total) * 100)
          })
        }
      })
    }

    xhr.addEventListener('load', () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const response = JSON.parse(xhr.responseText)
          resolve(response)
        } catch {
          reject(new ApiError(xhr.status, 'Invalid response from server'))
        }
      } else {
        try {
          const errorData = JSON.parse(xhr.responseText)
          reject(new ApiError(xhr.status, errorData.error || 'Upload failed', errorData.details))
        } catch {
          reject(new ApiError(xhr.status, 'Upload failed'))
        }
      }
    })

    xhr.addEventListener('error', () => {
      reject(new ApiError(0, 'Network error during upload'))
    })

    xhr.addEventListener('abort', () => {
      reject(new ApiError(0, 'Upload aborted'))
    })

    xhr.open('POST', `${API_URL}/upload`)

    // Read per attempt, so the retry carries the refreshed token.
    const token = authService.getToken()
    if (token) {
      xhr.setRequestHeader('Authorization', `Bearer ${token}`)
    }

    // Cross-origin request, so the refresh cookie needs this to travel at all.
    xhr.withCredentials = true

    xhr.send(formData)
  })
}
