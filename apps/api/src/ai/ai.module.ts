import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { IntegrationsModule } from '../integrations/integrations.module';
import { PosModule } from '../pos/pos.module';
import { HrModule } from '../hr/hr.module';
import { DashboardModule } from '../dashboard/dashboard.module';
import { ReportsModule } from '../reports/reports.module';
import { AgentInsightsService } from './agent-insights.service';
import { AgentLoopService } from './agent-loop.service';
import { PlatformAgentService } from './platform-agent.service';
import { PublicAgentService } from './public-agent.service';
import { AgentService } from './agent.service';
import { AgentToolsService } from './agent-tools.service';
import { AgentEvalService } from './agent-eval.service';
import { AiAdminController } from './ai-admin.controller';
import { AiController } from './ai.controller';
import { AiConfigService } from './ai-config.service';
import { AiProviderClient } from './ai-provider.client';
import { AiMemoryService } from './ai-memory.service';
import { AssistantService } from './assistant.service';

/**
 * Módulo OpenManus AI (§ Fase 7). Junta a configuração de provedores (gerida
 * pelo Super Admin), o cliente HTTP agnóstico e o assistente profissional.
 */
@Module({
  imports: [AuditModule, IntegrationsModule, PosModule, HrModule, DashboardModule, ReportsModule],
  controllers: [AiController, AiAdminController],
  providers: [AiConfigService, AiProviderClient, AiMemoryService, AssistantService, AgentLoopService, AgentInsightsService, PlatformAgentService, PublicAgentService, AgentService, AgentToolsService, AgentEvalService],
  exports: [AiConfigService, AiProviderClient, AssistantService, AiMemoryService, AgentLoopService, PublicAgentService],
})
export class AiModule {}
