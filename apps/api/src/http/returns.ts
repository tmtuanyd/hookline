import {
  applyDecorators,
  SerializeOptions,
  type StandardSchemaSerializerInterceptorOptions,
} from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';

type Schema = NonNullable<StandardSchemaSerializerInterceptorOptions['schema']>;

/**
 * Declares the response of a handler once, for two readers: the serialiser,
 * which drops every field the schema does not name, and the OpenAPI document.
 */
export function Returns(schema: Schema, options: { status?: number; description: string }): MethodDecorator {
  return applyDecorators(
    SerializeOptions({ schema }),
    ApiResponse({ status: options.status ?? 200, description: options.description, standardSchema: schema }),
  );
}
