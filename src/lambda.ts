import serverlessExpress from "@codegenie/serverless-express";
import type { APIGatewayProxyEvent, APIGatewayProxyResult, Callback, Context } from "aws-lambda";
import { app } from "./app";

const expressHandler = serverlessExpress({ app });

/** HTTP API Gateway Lambda entrypoint (maintenance actions live in infrastructure/lambda/terms-sync). */
export const handler = async (
  event: APIGatewayProxyEvent,
  context: Context,
  callback: Callback<APIGatewayProxyResult>,
): Promise<APIGatewayProxyResult | void> => {
  return await expressHandler(event, context, callback);
};

export default handler;
