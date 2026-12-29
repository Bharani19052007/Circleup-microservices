import { z } from "zod";

export const loginSchema = z.object({
  email: z.string().trim().email("Enter a valid email address"),
  password: z.string().min(1, "Password is required").max(128),
});

export const registerSchema = z
  .object({
    email: z.string().trim().email("Enter a valid email address").max(254),
    password: z
      .string()
      .min(8, "Password must be at least 8 characters")
      .max(128, "Password cannot exceed 128 characters"),
    confirmPassword: z.string().min(1, "Confirm your password"),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: "Passwords do not match",
    path: ["confirmPassword"],
  });

export const forgotPasswordSchema = z.object({
  email: z.string().trim().email("Enter a valid email address").max(254),
});

export const resetPasswordSchema = z
  .object({
    new_password: z
      .string()
      .min(8, "Password must be at least 8 characters")
      .max(128, "Password cannot exceed 128 characters"),
    confirmPassword: z.string().min(1, "Confirm your password"),
  })
  .refine((data) => data.new_password === data.confirmPassword, {
    message: "Passwords do not match",
    path: ["confirmPassword"],
  });

export const profileSchema = z.object({
  full_name: z.string().trim().max(120, "Max 120 characters").optional().or(z.literal("")),
  username: z.string().trim().max(64, "Max 64 characters").optional().or(z.literal("")),
  bio: z.string().trim().max(500, "Max 500 characters").optional().or(z.literal("")),
  avatar_url: z
    .string()
    .trim()
    .max(2048)
    .refine(
      (val) => !val || /^https?:\/\/.+/i.test(val),
      "Avatar URL must start with http:// or https://"
    )
    .optional()
    .or(z.literal("")),
});

export const changePasswordSchema = z
  .object({
    current_password: z.string().min(1, "Current password is required"),
    new_password: z
      .string()
      .min(8, "New password must be at least 8 characters")
      .max(128),
  })
  .refine((d) => d.current_password !== d.new_password, {
    message: "New password must differ from current password",
    path: ["new_password"],
  });

export const createGroupSchema = z.object({
  name: z.string().trim().min(1, "Group name is required").max(100, "Max 100 characters"),
  description: z.string().trim().max(1000, "Max 1000 characters").optional().or(z.literal("")),
});

export const invitationSchema = z
  .object({
    invite_type: z.enum(["LINK", "EMAIL", "PHONE"]),
    recipient: z.string().trim().optional().or(z.literal("")),
  })
  .superRefine((val, ctx) => {
    if (val.invite_type === "EMAIL") {
      const emailOk = val.recipient && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val.recipient);
      if (!emailOk) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["recipient"],
          message: "Enter a valid recipient email",
        });
      }
    }
    if (val.invite_type === "PHONE") {
      const phoneOk = val.recipient && /^\+[1-9]\d{7,14}$/.test(val.recipient);
      if (!phoneOk) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["recipient"],
          message: "Phone must include country code (e.g. +14155552671)",
        });
      }
    }
  });

export const createPinSchema = z.object({
  label: z.string().trim().min(1, "Pin label is required").max(100, "Max 100 characters"),
  latitude: z.coerce.number().min(-90).max(90),
  longitude: z.coerce.number().min(-180).max(180),
});
