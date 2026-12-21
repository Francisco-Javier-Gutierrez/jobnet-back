import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockS3Send, mockSESSend, mockGetSignedUrl, mockDynamoSend } = vi.hoisted(() => {
  return {
    mockS3Send: vi.fn(),
    mockSESSend: vi.fn(),
    mockGetSignedUrl: vi.fn(),
    mockDynamoSend: vi.fn(),
  };
});

vi.mock("@aws-sdk/client-dynamodb", () => ({
  DynamoDBClient: class {},
}));

vi.mock("@aws-sdk/lib-dynamodb", () => ({
  DynamoDBDocumentClient: {
    from: () => ({ send: mockDynamoSend }),
  },
  GetCommand: class {
    constructor(public params: any) {}
  },
  PutCommand: class {
    constructor(public params: any) {}
  },
  QueryCommand: class {
    constructor(public params: any) {}
  },
}));

vi.mock("@aws-sdk/client-s3", () => ({
  S3Client: class {
    send = mockS3Send;
  },
  PutObjectCommand: class {
    constructor(public params: any) {}
  },
  GetObjectCommand: class {
    constructor(public params: any) {}
  },
}));

vi.mock("@aws-sdk/s3-request-presigner", () => ({
  getSignedUrl: mockGetSignedUrl,
}));

vi.mock("@aws-sdk/client-ses", () => ({
  SESClient: class {
    send = mockSESSend;
  },
  SendEmailCommand: class {
    constructor(public params: any) {}
  },
}));

import { getUploadPresignedUrl, getViewPresignedUrl, sendNotificationEmail } from "./uploads";

const authHeaders = { "x-user-id": "user-123" };
const adminHeaders = { "x-user-id": "admin-1", "x-user-role": "ADMIN" };

describe("jobs uploads & emails handlers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockS3Send.mockReset();
    mockSESSend.mockReset();
    mockGetSignedUrl.mockReset();
    mockDynamoSend.mockReset();
    mockDynamoSend.mockResolvedValue({ Items: [] });
    mockGetSignedUrl.mockResolvedValue("https://s3.amazonaws.com/presigned-url");
    mockSESSend.mockResolvedValue({});
  });

  describe("getUploadPresignedUrl", () => {
    it("should return 401 if unauthenticated", async () => {
      const event = {
        queryStringParameters: { filename: "cv.pdf", size: "1024" },
      } as any;
      const res = await getUploadPresignedUrl(event, {} as any, () => {});
      expect(res.statusCode).toBe(401);
    });

    it("should return 400 if filename contains a dangerous executable extension", async () => {
      const event = {
        headers: authHeaders,
        queryStringParameters: { filename: "virus.exe", size: "1024" },
      } as any;

      const res = await getUploadPresignedUrl(event, {} as any, () => {});
      expect(res.statusCode).toBe(400);
      expect(JSON.parse(res.body).error).toContain("Extensión de archivo peligrosa");
    });

    it("should return 400 if filename has double extension suspicious pattern (e.g. cv.pdf.xyz)", async () => {
      const event = {
        headers: authHeaders,
        queryStringParameters: { filename: "cv.pdf.xyz", size: "1024" },
      } as any;

      const res = await getUploadPresignedUrl(event, {} as any, () => {});
      expect(res.statusCode).toBe(400);
      expect(JSON.parse(res.body).error).toContain("Validación de doble extensión fallida");
    });

    it("should reject SVG uploads and SVG content type for security", async () => {
      const svgByName = await getUploadPresignedUrl(
        {
          headers: authHeaders,
          queryStringParameters: {
            filename: "logo.svg",
            size: "1024",
            folder: "logos",
          },
        } as any,
        {} as any,
        () => {},
      );
      expect(svgByName.statusCode).toBe(400);

      const svgByMime = await getUploadPresignedUrl(
        {
          headers: authHeaders,
          queryStringParameters: {
            filename: "logo.png",
            size: "1024",
            folder: "logos",
            contentType: "image/svg+xml",
          },
        } as any,
        {} as any,
        () => {},
      );
      expect(svgByMime.statusCode).toBe(400);
      expect(JSON.parse(svgByMime.body).error).toContain("no permitido");
    });

    it("should reject extensionless filenames and missing contentType", async () => {
      const noExt = await getUploadPresignedUrl(
        {
          headers: authHeaders,
          queryStringParameters: {
            filename: "index",
            size: "500",
            folder: "jobs",
            contentType: "application/pdf",
          },
        } as any,
        {} as any,
        () => {},
      );
      expect(noExt.statusCode).toBe(400);

      const noContentType = await getUploadPresignedUrl(
        {
          headers: authHeaders,
          queryStringParameters: { filename: "cv.pdf", size: "500", folder: "resumes" },
        } as any,
        {} as any,
        () => {},
      );
      expect(noContentType.statusCode).toBe(400);
    });

    it("should return 400 if size is missing or invalid", async () => {
      const event1 = { headers: authHeaders, queryStringParameters: { filename: "cv.pdf" } } as any;
      const res1 = await getUploadPresignedUrl(event1, {} as any, () => {});
      expect(res1.statusCode).toBe(400);

      const event2 = {
        headers: authHeaders,
        queryStringParameters: { filename: "cv.pdf", size: "abc" },
      } as any;
      const res2 = await getUploadPresignedUrl(event2, {} as any, () => {});
      expect(res2.statusCode).toBe(400);
    });

    it("should return 400 if size exceeds 5MB limit", async () => {
      const event = {
        headers: authHeaders,
        queryStringParameters: {
          filename: "video.mp4",
          size: (6 * 1024 * 1024).toString(),
          contentType: "application/octet-stream",
        },
      } as any;

      const res = await getUploadPresignedUrl(event, {} as any, () => {});
      expect(res.statusCode).toBe(400);
      expect(JSON.parse(res.body).error).toContain("supera el límite de 5MB");
    });

    it("should return 400 for path traversal or disallowed folders/filenames", async () => {
      const traversal = await getUploadPresignedUrl(
        {
          headers: authHeaders,
          queryStringParameters: { filename: "../secret.pdf", size: "1024", folder: "resumes" },
        } as any,
        {} as any,
        () => {},
      );
      expect(traversal.statusCode).toBe(400);

      const badFolder = await getUploadPresignedUrl(
        {
          headers: authHeaders,
          queryStringParameters: { filename: "cv.pdf", size: "1024", folder: "../etc" },
        } as any,
        {} as any,
        () => {},
      );
      expect(badFolder.statusCode).toBe(400);
    });

    it("should return 200 with presigned URL and key on success", async () => {
      const event = {
        headers: authHeaders,
        queryStringParameters: {
          filename: "mi curriculum.pdf",
          size: "2048",
          folder: "resumes",
          userId: "user-123",
          contentType: "application/pdf",
        },
      } as any;

      const res = await getUploadPresignedUrl(event, {} as any, () => {});
      expect(res.statusCode).toBe(200);

      const data = JSON.parse(res.body);
      expect(data.url).toBe("https://s3.amazonaws.com/presigned-url");
      expect(data.key).toContain("uploads/resumes/user-123/");
      expect(data.key).toContain("mi_curriculum.pdf");
      expect(data.publicUrl).toContain("https://");
    });

    it("should ignore userId from query string and use authenticated identity", async () => {
      const event = {
        headers: { "x-user-id": "real-user" },
        queryStringParameters: {
          filename: "cv.pdf",
          size: "1024",
          folder: "resumes",
          userId: "victim-user",
          contentType: "application/pdf",
        },
      } as any;
      const res = await getUploadPresignedUrl(event, {} as any, () => {});
      expect(res.statusCode).toBe(200);
      const data = JSON.parse(res.body);
      expect(data.key).toContain("uploads/resumes/real-user/");
      expect(data.key).not.toContain("victim-user");
    });

    it("should return 500 on S3 signing error", async () => {
      mockGetSignedUrl.mockRejectedValueOnce(new Error("S3 signing error"));

      const event = {
        headers: authHeaders,
        queryStringParameters: {
          filename: "doc.pdf",
          size: "100",
          contentType: "application/pdf",
        },
      } as any;

      const res = await getUploadPresignedUrl(event, {} as any, () => {});
      expect(res.statusCode).toBe(500);
      expect(JSON.parse(res.body).error).toBe("Error interno del servidor");
    });
  });

  describe("sendNotificationEmail", () => {
    it("should send SES email successfully as admin", async () => {
      const event = {
        headers: adminHeaders,
        body: JSON.stringify({
          to: "user@example.com",
          subject: "Nueva Notificación",
          message: "Hola mundo",
        }),
      } as any;

      const res = await sendNotificationEmail(event, {} as any, () => {});
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body).success).toBe(true);
      expect(mockSESSend).toHaveBeenCalledTimes(1);
    });

    it("should reject unauthenticated callers with 401", async () => {
      const event = {
        body: JSON.stringify({ to: "victim@example.com", subject: "Phish", message: "Click" }),
      } as any;
      const res = await sendNotificationEmail(event, {} as any, () => {});
      expect(res.statusCode).toBe(401);
      expect(mockSESSend).not.toHaveBeenCalled();
    });

    it("should reject non-admin authenticated callers with 403", async () => {
      const event = {
        headers: { "x-user-id": "user-1", "x-user-role": "CANDIDATO" },
        body: JSON.stringify({ to: "victim@example.com", subject: "Phish", message: "Click" }),
      } as any;
      const res = await sendNotificationEmail(event, {} as any, () => {});
      expect(res.statusCode).toBe(403);
      expect(mockSESSend).not.toHaveBeenCalled();
    });

    it("should return 400 on invalid JSON body or invalid email payload", async () => {
      const invalidJson = await sendNotificationEmail(
        { headers: adminHeaders, body: "{not-json" } as any,
        {} as any,
        () => {},
      );
      expect(invalidJson.statusCode).toBe(400);

      const invalidPayload = await sendNotificationEmail(
        { headers: adminHeaders, body: JSON.stringify({ to: "not-an-email" }) } as any,
        {} as any,
        () => {},
      );
      expect(invalidPayload.statusCode).toBe(400);
    });

    it("should return 500 on SES service failure", async () => {
      mockSESSend.mockRejectedValueOnce(new Error("SES service error"));

      const event = {
        headers: adminHeaders,
        body: JSON.stringify({
          to: "user@example.com",
          subject: "Test",
          message: "Test",
        }),
      } as any;

      const res = await sendNotificationEmail(event, {} as any, () => {});
      expect(res.statusCode).toBe(500);
      expect(JSON.parse(res.body).error).toBe("Error interno del servidor");
    });
  });

  describe("getViewPresignedUrl", () => {
    it("should return 401 if unauthenticated", async () => {
      const event = {
        queryStringParameters: { key: "uploads/documents/cand-1/cert.pdf" },
      } as any;
      const res = await getViewPresignedUrl(event, {} as any, () => {});
      expect(res.statusCode).toBe(401);
    });

    it("should return 400 if key and url are missing", async () => {
      const event = { headers: authHeaders, queryStringParameters: {} } as any;
      const res = await getViewPresignedUrl(event, {} as any, () => {});
      expect(res.statusCode).toBe(400);
      expect(JSON.parse(res.body).error).toContain("El parámetro 'key' o 'url' es requerido");
    });

    it("should return 403 if key does not start with uploads/", async () => {
      const event = {
        headers: authHeaders,
        queryStringParameters: { key: "secrets/config.json" },
      } as any;
      const res = await getViewPresignedUrl(event, {} as any, () => {});
      expect(res.statusCode).toBe(403);
      expect(JSON.parse(res.body).error).toContain("Acceso no autorizado");
    });

    it("should return 403 for path traversal or unknown folders", async () => {
      const traversal = await getViewPresignedUrl(
        {
          headers: authHeaders,
          queryStringParameters: { key: "uploads/resumes/../../secrets/config.json" },
        } as any,
        {} as any,
        () => {},
      );
      expect(traversal.statusCode).toBe(403);

      const unknownFolder = await getViewPresignedUrl(
        {
          headers: authHeaders,
          queryStringParameters: { key: "uploads/private/cand-1/file.pdf" },
        } as any,
        {} as any,
        () => {},
      );
      expect(unknownFolder.statusCode).toBe(403);
    });

    it("should return 200 with presigned GET url and 1 hour expiration", async () => {
      const event = {
        headers: authHeaders,
        queryStringParameters: { key: "uploads/documents/user-123/cert.pdf" },
      } as any;
      const res = await getViewPresignedUrl(event, {} as any, () => {});
      expect(res.statusCode).toBe(200);
      const data = JSON.parse(res.body);
      expect(data.url).toBe("https://s3.amazonaws.com/presigned-url");
      expect(data.key).toBe("uploads/documents/user-123/cert.pdf");
      expect(data.expiresIn).toBe(3600);
    });

    it("should enforce folder ownership: private docs denied to other users, resumes allowed to organizations", async () => {
      const privateDenied = await getViewPresignedUrl(
        {
          headers: authHeaders,
          queryStringParameters: { key: "uploads/documents/cand-1/cert.pdf" },
        } as any,
        {} as any,
        () => {},
      );
      expect(privateDenied.statusCode).toBe(403);

      mockDynamoSend
        .mockResolvedValueOnce({ Items: [{ SK: "APP#job-1" }] })
        .mockResolvedValueOnce({ Item: { empresaUuid: "recruiter-1" } });
      const resumeRecruiter = await getViewPresignedUrl(
        {
          headers: { "x-user-id": "recruiter-1", "x-user-role": "ORGANIZACION" },
          queryStringParameters: { key: "uploads/resumes/cand-1/cv.pdf" },
        } as any,
        {} as any,
        () => {},
      );
      expect(resumeRecruiter.statusCode).toBe(200);

      mockDynamoSend.mockResolvedValueOnce({ Items: [] });
      const unrelatedOrg = await getViewPresignedUrl(
        {
          headers: { "x-user-id": "other-org", "x-user-role": "ORGANIZACION" },
          queryStringParameters: { key: "uploads/resumes/cand-1/cv.pdf" },
        } as any,
        {} as any,
        () => {},
      );
      expect(unrelatedOrg.statusCode).toBe(403);

      const resumeCandidate = await getViewPresignedUrl(
        {
          headers: { "x-user-id": "cand-2", "x-user-role": "CANDIDATO" },
          queryStringParameters: { key: "uploads/resumes/cand-1/cv.pdf" },
        } as any,
        {} as any,
        () => {},
      );
      expect(resumeCandidate.statusCode).toBe(403);
    });

    it("should extract key from full url parameter and return 200", async () => {
      const event = {
        headers: authHeaders,
        queryStringParameters: {
          url: "https://jobnet-uploads-prod.s3.us-east-1.amazonaws.com/uploads/resumes/user-123/cv.pdf",
        },
      } as any;
      const res = await getViewPresignedUrl(event, {} as any, () => {});
      expect(res.statusCode).toBe(200);
      const data = JSON.parse(res.body);
      expect(data.key).toBe("uploads/resumes/user-123/cv.pdf");
    });

    it("should enforce explicit grants for participant-folder uploads", async () => {
      const key = "uploads/chat/cand-2/123-foto.png";
      mockDynamoSend.mockResolvedValue({ Items: [] });
      const denied = await getViewPresignedUrl(
        {
          headers: authHeaders,
          queryStringParameters: { key },
        } as any,
        {} as any,
        () => {},
      );
      expect(denied.statusCode).toBe(403);

      mockDynamoSend.mockReset();
      mockDynamoSend.mockResolvedValueOnce({
        Item: { PK: `UPLOAD_ACCESS#${key}`, SK: "USER#user-123" },
      });
      const granted = await getViewPresignedUrl(
        {
          headers: authHeaders,
          queryStringParameters: { key },
        } as any,
        {} as any,
        () => {},
      );
      expect(granted.statusCode).toBe(200);

      const owner = await getViewPresignedUrl(
        {
          headers: { "x-user-id": "cand-2" },
          queryStringParameters: { key },
        } as any,
        {} as any,
        () => {},
      );
      expect(owner.statusCode).toBe(200);
    });

    it("should return 500 on S3 signing error", async () => {
      mockGetSignedUrl.mockRejectedValueOnce(new Error("S3 GetObject failed"));
      const event = {
        headers: authHeaders,
        queryStringParameters: { key: "uploads/documents/user-123/cert.pdf" },
      } as any;
      const res = await getViewPresignedUrl(event, {} as any, () => {});
      expect(res.statusCode).toBe(500);
      expect(JSON.parse(res.body).error).toBe("Error interno del servidor");
    });
  });
});
