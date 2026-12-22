
FROM node:24-alpine

WORKDIR /app

COPY package*.json ./

RUN npm ci

COPY . .

EXPOSE 5004
EXPOSE 50054

CMD ["npm", "start"]
