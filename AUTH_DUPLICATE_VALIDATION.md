# Auth Duplicate Validation — Flutter Integration

Production base URL: `https://api.fastridelive.com`

No Flutter env vars change is required if the app already uses this base URL.

## Headers (all three endpoints)

| Header | Value | Required |
|---|---|---|
| `Content-Type` | `application/json` | Yes |
| `Accept` | `application/json` | Recommended |
| `Authorization` | — | **Not required** (public) |

---

## 1) Check availability

- **Method / URL:** `POST https://api.fastridelive.com/api/auth/check-availability`
- **Body:**
  - `email` (string, optional)
  - `phone` (string, optional, E.164 e.g. `+923001234567`)
  - At least one of `email` / `phone` is required

### Success — both available
```json
{
  "success": true,
  "data": {
    "email_available": true,
    "phone_available": true
  }
}
```

### Duplicate email
```json
{
  "success": true,
  "data": {
    "email_available": false,
    "phone_available": true
  },
  "errors": {
    "email": "This email address is already registered."
  }
}
```

### Duplicate phone
```json
{
  "success": true,
  "data": {
    "email_available": true,
    "phone_available": false
  },
  "errors": {
    "phone": "This phone number is already registered."
  }
}
```

### Both duplicate
```json
{
  "success": true,
  "data": {
    "email_available": false,
    "phone_available": false
  },
  "errors": {
    "email": "This email address is already registered.",
    "phone": "This phone number is already registered."
  }
}
```

### Validation error (400)
```json
{
  "message": ["Please provide a valid email"],
  "error": "Bad Request",
  "statusCode": 400
}
```

---

## 2) Signup

- **Method / URL:** `POST https://api.fastridelive.com/api/auth/signup`
- **Body:**
  - `name` (string)
  - `email` (string)
  - `phone` (string, E.164)
  - `password` (string, min 8)
  - `gender` (`male` | `female`)

### Success (201)
```json
{
  "message": "User registered successfully. Please verify your email with the OTP sent.",
  "user": {
    "id": "uuid",
    "name": "Test User",
    "email": "user@example.com",
    "phone": "+923001234567"
  }
}
```

### Duplicate email (409)
```json
{
  "success": false,
  "code": "DUPLICATE_USER_DATA",
  "message": "Registration details already exist.",
  "errors": {
    "email": "This email address is already registered."
  }
}
```

### Duplicate phone (409)
```json
{
  "success": false,
  "code": "DUPLICATE_USER_DATA",
  "message": "Registration details already exist.",
  "errors": {
    "phone": "This phone number is already registered."
  }
}
```

### Both duplicate (409)
```json
{
  "success": false,
  "code": "DUPLICATE_USER_DATA",
  "message": "Registration details already exist.",
  "errors": {
    "email": "This email address is already registered.",
    "phone": "This phone number is already registered."
  }
}
```

Signup always re-validates uniqueness even if availability was checked earlier.

---

## 3) Login

- **Method / URL:** `POST https://api.fastridelive.com/api/auth/login`
- **Body:**
  - `email` (string)
  - `password` (string)

### Success (200)
Returns `message`, `token`, `refresh_token`, `user`.

### Invalid credentials (401)
```json
{
  "success": false,
  "code": "INVALID_CREDENTIALS",
  "message": "Invalid email or password",
  "statusCode": 401
}
```

Login never returns duplicate-registration errors. Unknown email and wrong password share the same credentials message (security policy).

---

## Database constraints

`users.email` and `users.phone` already have unique constraints. Signup maps unique-violation races to the same structured `DUPLICATE_USER_DATA` 409 response.
