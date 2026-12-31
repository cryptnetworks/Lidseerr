import { support } from './locale-support.mts';
import type { Profile } from '../shared/profile.mts';
const localized: Record<string, [string, string]> = {
  ...support,
  'My profile': ['Mi perfil', 'ملفي الشخصي'],
  Music: ['Música', 'الموسيقى'],
  Users: ['Usuarios', 'المستخدمون'],
  'Search music': ['Buscar música', 'بحث عن موسيقى'],
  'Search artists, albums and pages': [
    'Buscar artistas, álbumes y páginas',
    'بحث عن فنانين وألبومات وصفحات',
  ],
  'View artist': ['Ver artista', 'عرض الفنان'],
  'Compact view': ['Vista compacta', 'عرض مختصر'],
  'Full album page': ['Ver álbum completo', 'صفحة الألبوم الكاملة'],
  'Pending review': ['Pendiente de revisión', 'بانتظار المراجعة'],
  'Review queue': ['Cola de revisión', 'قائمة المراجعة'],
  'All history': ['Todo el historial', 'السجل الكامل'],
  'Request policy': ['Política de solicitudes', 'سياسة الطلبات'],
  Withdrawn: ['Retirada', 'مسحوب'],
  'My recent requests': ['Mis solicitudes recientes', 'طلباتي الأخيرة'],
  'Follow progress': ['Seguir progreso', 'متابعة التقدم'],
  'Request completion': ['Solicitar que se complete', 'طلب الإكمال'],
  Approve: ['Aprobar', 'موافقة'],
  Decline: ['Rechazar', 'رفض'],
  Refresh: ['Actualizar', 'تحديث'],
  'Find requests': ['Buscar solicitudes', 'بحث الطلبات'],
  'Select albums to request': [
    'Selecciona álbumes para solicitar',
    'حدد ألبومات للطلب',
  ],
  'Request for a member': ['Solicitar para un miembro', 'طلب لعضو'],
  'Review import': ['Revisar importación', 'مراجعة الاستيراد'],
  Discover: ['Descubrir', 'استكشف'],
  'My Requests': ['Mis solicitudes', 'طلباتي'],
  'Import Assistance': ['Ayuda de importación', 'مساعدة الاستيراد'],
  'Service health': ['Estado de servicios', 'حالة الخدمات'],
  Notifications: ['Notificaciones', 'الإشعارات'],
  'Lists & Issues': ['Listas y problemas', 'القوائم والمشكلات'],
  People: ['Personas', 'الأشخاص'],
  Settings: ['Ajustes', 'الإعدادات'],
  Setup: ['Configuración', 'الإعداد'],
  Activity: ['Actividad', 'النشاط'],
  'My account': ['Mi cuenta', 'حسابي'],
  'Account menu': ['Menú de cuenta', 'قائمة الحساب'],
  More: ['Más', 'المزيد'],
  Imports: ['Importaciones', 'الواردات'],
  'Sign out': ['Cerrar sesión', 'تسجيل الخروج'],
  'Search artists and albums': [
    'Buscar artistas y álbumes',
    'بحث عن فنانين وألبومات',
  ],
  'Request music': ['Solicitar música', 'طلب موسيقى'],
  'Find an artist or album': [
    'Buscar un artista o álbum',
    'ابحث عن فنان أو ألبوم',
  ],
  'Search Lidarr': ['Buscar en Lidarr', 'البحث في Lidarr'],
  'Search MusicBrainz': ['Buscar en MusicBrainz', 'البحث في MusicBrainz'],
  Profile: ['Perfil', 'الملف الشخصي'],
  Requests: ['Solicitudes', 'الطلبات'],
  Imported: ['Importados', 'المستوردة'],
  Following: ['Siguiendo', 'أتابع'],
  Saved: ['Guardados', 'المحفوظات'],
  'Open issues': ['Problemas abiertos', 'مشكلات مفتوحة'],
  'Display name': ['Nombre visible', 'الاسم المعروض'],
  'Avatar color': ['Color del avatar', 'لون الصورة'],
  Language: ['Idioma', 'اللغة'],
  'Time zone': ['Zona horaria', 'المنطقة الزمنية'],
  'Device time zone': ['Zona del dispositivo', 'منطقة الجهاز'],
  'Save profile': ['Guardar perfil', 'حفظ الملف'],
  Back: ['Volver', 'العودة'],
  'Customize Discover': ['Personalizar Descubrir', 'تخصيص الاستكشاف'],
  Watchlist: ['Mi lista', 'قائمة المتابعة'],
  'Recent requests': ['Solicitudes recientes', 'الطلبات الأخيرة'],
  'New Releases': ['Novedades', 'إصدارات جديدة'],
  'Coming Soon': ['Próximamente', 'قريبًا'],
  'Recently Added Artists': ['Artistas recientes', 'فنانون جدد'],
  'More Artists': ['Más artistas', 'فنانون آخرون'],
  Albums: ['Álbumes', 'ألبومات'],
  Artists: ['Artistas', 'الفنانون'],
  Tracks: ['Pistas', 'المقاطع'],
  Search: ['Buscar', 'بحث'],
  Filters: ['Filtros', 'عوامل التصفية'],
  Reset: ['Restablecer', 'إعادة ضبط'],
  'Show less': ['Ver menos', 'عرض أقل'],
  Recheck: ['Volver a comprobar', 'تحقق مجددًا'],
  'Request album': ['Solicitar álbum', 'طلب الألبوم'],
  Review: ['Revisar', 'مراجعة'],
  Delivery: ['Entrega', 'التسليم'],
  Pending: ['Pendiente', 'قيد الانتظار'],
  Approved: ['Aprobada', 'مقبول'],
  Declined: ['Rechazada', 'مرفوض'],
  Available: ['Disponible', 'متوفر'],
  'Try again': ['Reintentar', 'أعد المحاولة'],
  'No matches': ['Sin resultados', 'لا توجد نتائج'],
  Offline: ['Sin conexión', 'غير متصل'],
};
let locale: Profile['language'] = 'en';
let zone: string | undefined;
export function setLocale(profile?: Profile) {
  locale = profile?.language ?? 'en';
  zone = profile?.zone || undefined;
  document.documentElement.lang = locale;
  document.documentElement.dir = locale === 'ar' ? 'rtl' : 'ltr';
}
export function translate(key: string) {
  return locale === 'en'
    ? key
    : (localized[key]?.[locale === 'es' ? 0 : 1] ?? key);
}
export function dateText(date: Date) {
  return date.toLocaleString(locale, { timeZone: zone });
}
export function totalResults(count: number) {
  const forms: Partial<Record<Intl.LDMLPluralRule, string>> =
    locale === 'es'
      ? { one: 'resultado', other: 'resultados' }
      : locale === 'ar'
        ? {
            one: 'نتيجة',
            two: 'نتيجتان',
            few: 'نتائج',
            many: 'نتيجة',
            other: 'نتيجة',
          }
        : { one: 'result', other: 'results' };
  return (
    count.toLocaleString(locale) +
    ' ' +
    (forms[new Intl.PluralRules(locale).select(count)] ?? forms.other)
  );
}
