import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import type { JwtPayload } from '@nexus/types';
import type { Env } from '../../config/env.validation';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(config: ConfigService<Env, true>) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: config.get('JWT_ACCESS_SECRET', { infer: true }),
    });
  }

  /** O retorno é colocado em request.user. */
  async validate(payload: JwtPayload & { typ?: string }): Promise<JwtPayload> {
    // A mesma chave assina também as sessões dos clientes da loja e do registo de empresas (`typ`):
    // são verdadeiras, mas não são da equipa — nunca entram nas rotas do painel nem da caixa.
    if (payload.typ || (payload.subjectType !== 'PLATFORM' && payload.subjectType !== 'TENANT')) throw new UnauthorizedException('Sessão inválida para esta área.');
    return payload;
  }
}
