import { Module } from '@nestjs/common';
import { NotifyModule } from './common/notify/notify.module';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { UploadOffloadInterceptor } from './common/storage/upload-offload.interceptor';
import { IdempotencyInterceptor } from './common/idempotency.interceptor';
import { ThrottlerModule } from '@nestjs/throttler';
import { ClientIpThrottlerGuard, sessionOf } from './common/client-ip-throttler.guard';
import { validateEnv, type Env } from './config/env.validation';
import { PrismaModule } from './prisma/prisma.module';
import { IdentityModule } from './common/identity/email-registry.service';
import { EinvoiceModule } from './einvoice/einvoice.module';
import { AuditModule } from './audit/audit.module';
import { TenancyModule } from './tenancy/tenancy.module';
import { MailModule } from './common/mail/mail.module';
import { AuthModule } from './auth/auth.module';
import { OnboardingModule } from './onboarding/onboarding.module';
import { SuperAdminModule } from './super-admin/super-admin.module';
import { PosModule } from './pos/pos.module';
import { DevicesModule } from './devices/devices.module';
import { CompanyModule } from './company/company.module';
import { ReplicationModule } from './replication/replication.module';
import { ErpModule } from './erp/erp.module';
import { EcommerceModule } from './ecommerce/ecommerce.module';
import { RealtimeModule } from './realtime/realtime.module';
import { DashboardModule } from './dashboard/dashboard.module';
import { HrModule } from './hr/hr.module';
import { AiModule } from './ai/ai.module';
import { CamerasModule } from './cameras/cameras.module';
import { SiteModule } from './site/site.module';
import { PaymentsModule } from './payments/payments.module';
import { FiscalModule } from './fiscal/fiscal.module';
import { FiscalEngineModule } from './fiscal-engine/fiscal-engine.module';
import { PlatformBackupModule } from './platform-backup/platform-backup.module';
import { InfraBillingModule } from './infra-billing/infra-billing.module';
import { StaffModule } from './staff/staff.module';
import { BackupModule } from './backup/backup.module';
import { MigrationModule } from './migration/migration.module';
import { ChatModule } from './chat/chat.module';
import { RestaurantModule } from './restaurant/restaurant.module';
import { ServiceOrdersModule } from './services/service-orders.module';
import { HotelModule } from './hotel/hotel.module';
import { ClinicModule } from './clinic/clinic.module';
import { PharmacyModule } from './pharmacy/pharmacy.module';
import { VerticalModule } from './vertical/vertical.module';
import { InventoryModule } from './inventory/inventory.module';
import { LandingModule } from './landing/landing.module';
import { SubscriptionModule } from './subscription/subscription.module';
import { CashboxModule } from './cashbox/cashbox.module';
import { PromotionsModule } from './promotions/promotions.module';
import { ProfitModule } from './profit/profit.module';
import { ReportsModule } from './reports/reports.module';
import { ExpensesModule } from './expenses/expenses.module';
import { ReceivablesModule } from './receivables/receivables.module';
import { CashflowModule } from './cashflow/cashflow.module';
import { SupportModule } from './support/support.module';
import { PayablesModule } from './payables/payables.module';
import { CommissionsModule } from './commissions/commissions.module';
import { IntegrationsModule } from './integrations/integrations.module';
import { SecurityModule } from './security/security.module';
import { ReconciliationModule } from './reconciliation/reconciliation.module';
import { LeaveModule } from './leave/leave.module';
import { SyncModule } from './sync/sync.module';
import { DownloadsModule } from './downloads/downloads.module';
import { JwtAuthGuard } from './auth/guards/jwt-auth.guard';
import { RolesGuard } from './auth/guards/roles.guard';
import { AllExceptionsFilter } from './common/filters/http-exception.filter';
import { TenantContext } from './tenancy/tenant-context';
import { TenantContextInterceptor } from './tenancy/tenant-context.interceptor';
import { HealthController } from './health.controller';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate: validateEnv,
    }),
    ThrottlerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        throttlers: [
          {
            ttl: 60_000,
            // Quem entrou conta por SESSÃO; quem não entrou conta por ligação à internet, que em Angola é partilhada por muita gente.
            limit: (ctx) => (sessionOf(ctx.switchToHttp().getRequest()) ? config.get('RATE_LIMIT_SESSION_PER_MIN', { infer: true }) : config.get('RATE_LIMIT_IP_PER_MIN', { infer: true })),
          },
        ],
      }),
    }),
    PrismaModule,
    IdentityModule,
    EinvoiceModule,
    RealtimeModule,
    AuditModule,
    TenancyModule,
    MailModule,
    AuthModule,
    OnboardingModule,
    SuperAdminModule,
    PosModule,
    DevicesModule,
    CompanyModule,
    ReplicationModule,
    ErpModule,
    EcommerceModule,
    DashboardModule,
    HrModule,
    AiModule,
    CamerasModule,
    SiteModule,
    PaymentsModule,
    FiscalModule,
    FiscalEngineModule,
    PlatformBackupModule,
    InfraBillingModule,
    StaffModule,
    BackupModule,
    MigrationModule,
    LandingModule,
    SubscriptionModule,
    CashboxModule,
    PromotionsModule,
    ProfitModule,
    ReportsModule,
    ExpensesModule,
    ReceivablesModule,
    CashflowModule,
    SupportModule,
    PayablesModule,
    CommissionsModule,
    IntegrationsModule,
    SecurityModule,
    ReconciliationModule,
    LeaveModule,
    SyncModule,
    DownloadsModule,
    ChatModule,
    RestaurantModule,
    ServiceOrdersModule,
    HotelModule,
    ClinicModule,
    PharmacyModule,
    VerticalModule,
    InventoryModule,
    NotifyModule,
  ],
  controllers: [HealthController],
  providers: [
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
    { provide: APP_GUARD, useClass: ClientIpThrottlerGuard },
    {
      provide: APP_INTERCEPTOR,
      inject: [TenantContext],
      useFactory: (ctx: TenantContext) => new TenantContextInterceptor(ctx),
    },
    // Uploads (imagens/PDF em data URL) vão para o Cloudflare R2; a BD guarda só a ligação.
    { provide: APP_INTERCEPTOR, useClass: UploadOffloadInterceptor },
    { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class AppModule {}
