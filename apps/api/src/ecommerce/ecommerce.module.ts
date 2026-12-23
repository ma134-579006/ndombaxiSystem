import { KwanzaAdsAdminController, KwanzaAdsPublicController, KwanzaAdsService } from './kwanza-ads';
import { MediaMigrationService, MediaR2Controller, MediaR2Service } from './media-r2';
import { KwanzaMediaController, KwanzaMediaService } from './kwanza-media';
import { KwanzaBannersController, KwanzaBannersService } from './kwanza-banners';
import { KwanzaRulesService } from './kwanza-rules';
import { KwanzaAffiliateController } from './kwanza-affiliate';
import { KwanzaPayoutsAdminController, KwanzaPayoutsPublicController, KwanzaPayoutsService, KwanzaPayoutsSuperController } from './kwanza-payouts';
import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AiModule } from '../ai/ai.module';
import { PaymentsModule } from '../payments/payments.module';
import { PosModule } from '../pos/pos.module';
import { SiteModule } from '../site/site.module';
import { HotelModule } from '../hotel/hotel.module';
import { ServiceOrdersModule } from '../services/service-orders.module';
import { ClinicModule } from '../clinic/clinic.module';
import { FiscalModule } from '../fiscal/fiscal.module';
import { StorefrontController } from './storefront.controller';
import { OrdersController } from './orders.controller';
import { CustomerChatController } from './customer-chat.controller';
import { CustomerAuthService } from './customer-auth.service';
import { OrderChatService } from './order-chat.service';
import { CustomerChatService } from './customer-chat.service';
import { ShopAiService } from './shop-ai.service';
import { KwanzaAssistantController, KwanzaAssistantService } from './kwanza-assistant';
import { KwanzaWaCatalog } from './kwanza-wa-catalog';
import { StorefrontService } from './storefront.service';
import { OrdersService } from './orders.service';
import { TenantResolverService } from './tenant-resolver.service';

import { MarketingController } from './marketing.controller';
import { MarketingService } from './marketing.service';
import { MembersController } from './members.controller';
import { MembersService } from './members.service';
import { BannersController } from './banners.controller';
import { BannersService } from './banners.service';
import { AffiliatesController } from './affiliates.controller';
import { AffiliatesService } from './affiliates.service';
import { KwanzaAdminController, KwanzaPublicController } from './kwanza.controller';
import { KwanzaService } from './kwanza.service';
import { KwanzaLiveSyncInterceptor } from './kwanza-live-sync.interceptor';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { KwanzaCheckoutController, KwanzaCheckoutService } from './kwanza-checkout';
import { KwanzaTrustAdminController, KwanzaTrustPublicController, KwanzaTrustService } from './kwanza-trust';
import { AdminNotificationsController, AdminNotificationsService } from './admin-notifications';
import { NifLookupService } from './nif-lookup';
import { NifReverifyService } from './nif-reverify.service';
import { IdCheckService } from './id-check';
import { KwanzaAccountsService, KwanzaAssociatesAdminController, KwanzaPlatformChatsController, KwanzaSelfAccountController } from './kwanza-accounts';
import { KwanzaCompanyGeoController, KwanzaRankingPublicController, KwanzaRankingService } from './kwanza-ranking';
import { KwanzaShareController, KwanzaShareService } from './kwanza-share';
import { KwanzaVisualController, KwanzaVisualService } from './kwanza-visual';
import { KwanzaIdentityController } from './kwanza-identity';

@Module({
  imports: [PosModule, SiteModule, PaymentsModule, AiModule, HotelModule, ServiceOrdersModule, ClinicModule, FiscalModule, JwtModule.register({})],
  controllers: [KwanzaAssistantController, StorefrontController, OrdersController, CustomerChatController, MarketingController, MembersController, BannersController, AffiliatesController, KwanzaAffiliateController, KwanzaPublicController, KwanzaVisualController, KwanzaAdminController, KwanzaTrustPublicController, KwanzaTrustAdminController, KwanzaCheckoutController, KwanzaBannersController, MediaR2Controller, KwanzaMediaController, KwanzaIdentityController, KwanzaSelfAccountController, KwanzaAssociatesAdminController, KwanzaPlatformChatsController, KwanzaRankingPublicController, KwanzaCompanyGeoController, KwanzaShareController, KwanzaAdsPublicController, KwanzaAdsAdminController, AdminNotificationsController, KwanzaPayoutsPublicController, KwanzaPayoutsAdminController, KwanzaPayoutsSuperController],
  providers: [KwanzaRankingService, KwanzaShareService, 
    StorefrontService,
    OrdersService,
    OrderChatService,
    CustomerChatService,
    ShopAiService,
    KwanzaAssistantService,
    KwanzaWaCatalog,
    CustomerAuthService,
    TenantResolverService,
    MarketingService,
    MembersService,
    BannersService,
    AffiliatesService,
    KwanzaService,
    // Tempo real: alterações de produtos da empresa → marketplace/publicações ~2 s depois.
    { provide: APP_INTERCEPTOR, useClass: KwanzaLiveSyncInterceptor },
    NifLookupService,
    NifReverifyService,
    IdCheckService,
    KwanzaAccountsService,
    KwanzaVisualService,
    KwanzaTrustService,
    KwanzaCheckoutService,
    KwanzaBannersService,
    KwanzaAdsService,
    KwanzaMediaService,
    MediaR2Service,
    MediaMigrationService,
    KwanzaPayoutsService,
    KwanzaRulesService,
    AdminNotificationsService,
  ],
  exports: [AdminNotificationsService, MediaR2Service, KwanzaService],
})
export class EcommerceModule {}
