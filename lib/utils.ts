// Simple notification functions that work on both web and mobile
export function handleError(error: any, userMessage: string = 'An error occurred') {
  const detail = formatError(error);
  const fullMessage = detail && detail !== userMessage ? `${userMessage}: ${detail}` : userMessage;
  console.error('Error:', error);
  if (typeof window !== 'undefined') {
    window.alert(fullMessage);
  } else {
    const { Alert } = require('react-native');
    Alert.alert(userMessage, detail || undefined);
  }
}

export function showSuccess(message: string) {
  console.log('Success:', message);
}

export function showConfirmation(
  title: string,
  message: string,
  onConfirm: () => void,
  onCancel?: () => void
) {
  // For web, just confirm directly (no popup)
  if (typeof window !== 'undefined') {
    console.log('Confirmation:', title, message);
    onConfirm(); // Auto-confirm on web
  } else {
    // For mobile, still use Alert as fallback
    const { Alert } = require('react-native');
    Alert.alert(
      title,
      message,
      [
        { text: 'Cancel', style: 'cancel', onPress: onCancel },
        { text: 'Confirm', onPress: onConfirm },
      ]
    );
  }
}

export function formatError(error: any): string {
  if (typeof error === 'string') return error;
  if (error?.message) return error.message;
  return 'An unexpected error occurred';
}

// Validate email format
export function isValidEmail(email: string): boolean {
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  return emailRegex.test(email);
}

// Format date/time displaying exact time
export function formatRelativeDate(dateString: string): string {
  if (!dateString) return '';
  const date = new Date(dateString);
  if (isNaN(date.getTime())) return '';

  const now = new Date();
  const isToday = date.toDateString() === now.toDateString();
  const timeStr = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: true });

  if (isToday) {
    return timeStr;
  }

  const dateStr = date.toLocaleDateString([], { month: 'short', day: 'numeric' });
  return `${dateStr}, ${timeStr}`;
}

// Format standard date
export function formatDate(dateString: string): string {
  if (!dateString) return '';
  const date = new Date(dateString);
  if (isNaN(date.getTime())) return '';
  return date.toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' });
}

// Format due date countdown including time
/**
 * Parse a timestamp coming from Postgres.
 *
 * A `timestamptz` value includes an offset (e.g. `...Z` or `...+00:00`) and is
 * parsed as-is. A bare `timestamp` value has no offset, so `new Date()` would
 * interpret it in the device's local timezone — which makes the same value mean
 * a different instant on each device (deadlines appearing ~an hour early for
 * some students). We treat offset-less values as UTC, matching how they were
 * written, so every device agrees.
 */
export function parseTimestamp(value?: string | null): Date | null {
  if (!value) return null;
  const trimmed = String(value).trim();
  if (!trimmed) return null;
  const hasTimezone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed);
  const normalized = hasTimezone ? trimmed : trimmed.replace(' ', 'T') + 'Z';
  const parsed = new Date(normalized);
  return isNaN(parsed.getTime()) ? null : parsed;
}

export function formatDueDate(dueDateString: string): string {
  if (!dueDateString) return 'No due date';
  const dueDate = parseTimestamp(dueDateString);
  if (!dueDate) return 'Invalid date';

  const now = new Date();

  // Compare calendar days (local midnight boundaries), not elapsed milliseconds.
  // Using Math.ceil on the raw diff treated any due time later today as "tomorrow".
  const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((startOfDay(dueDate) - startOfDay(now)) / 86400000);

  const timeStr = dueDate.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: true });
  const dateStr = dueDate.toLocaleDateString([], { month: 'short', day: 'numeric' });

  if (dueDate.getTime() < now.getTime()) {
    return `Overdue (was due ${dateStr} at ${timeStr})`;
  }
  if (diffDays === 0) {
    return `Due today at ${timeStr}`;
  }
  if (diffDays === 1) {
    return `Due tomorrow at ${timeStr}`;
  }
  if (diffDays < 7) {
    return `Due in ${diffDays} days (${dateStr} at ${timeStr})`;
  }
  
  return `Due ${dateStr} at ${timeStr}`;
}

// Format file size in human readable format
export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return 'Size unknown';
  if (bytes === 0) return '0 Bytes';
  
  const k = 1024;
  const sizes = ['Bytes', 'KB', 'MB', 'GB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(k)), sizes.length - 1);
  
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

// Check if a date is overdue
export function isOverdue(dueDateString: string): boolean {
  const dueDate = new Date(dueDateString);
  const now = new Date();
  return now > dueDate;
}

// Generate a random password
export function generatePassword(length: number = 8): string {
  const charset = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let password = '';
  for (let i = 0; i < length; i++) {
    password += charset.charAt(Math.floor(Math.random() * charset.length));
  }
  return password;
}

// Validate phone number format
export function isValidPhone(phone: string): boolean {
  const phoneRegex = /^[\+]?[1-9][\d]{0,15}$/;
  return phoneRegex.test(phone.replace(/[\s\-\(\)]/g, ''));
}

// Truncate text to specified length
export function truncateText(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  return text.substring(0, maxLength - 3) + '...';
}

// Capitalize first letter of each word
export function capitalizeWords(text: string): string {
  return text.replace(/\w\S*/g, (txt) => 
    txt.charAt(0).toUpperCase() + txt.substr(1).toLowerCase()
  );
}
