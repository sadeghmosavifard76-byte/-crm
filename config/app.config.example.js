/**
 * تنظیمات پایه سامانه یکپارچه «امپراطور چرم» (وب + اپلیکیشن اندروید + سرور داکر)
 *
 * راهنمای امنیتی:
 * - هرگز کلید یا رمز عبور را اینجا قرار ندهید.
 * - برای همگام‌سازی بین وب و اپلیکیشن اندروید از سرور داکر اختصاصی خود (/api/v1) استفاده کنید.
 */
const APP_CONFIG = {
  appName: 'امپراطور چرم',
  appVersion: '4.1.0-docker',

  /**
   * حالت ذخیره‌سازی:
   * - 'local' : ذخیره‌سازی آفلاین روی دستگاه + بکاپ خودکار IndexedDB
   * - 'rest'  : همگام‌سازی مستقیم با سرور داکر اختصاصی امپراطور چرم (/api/v1)
   */
  backendMode: 'local',

  domesticServer: {
    baseUrl: '/api/v1',
    timeoutMs: 12000,
    withCredentials: false,
  },

  features: {
    enableSampleDataOnEmpty: true,
    autoBackupIntervalMinutes: 30,
    photoRetentionDays: 90,
  },
};

export {
  APP_CONFIG,
};
