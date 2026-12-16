import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import supabase from './config/supabase.js'

const app = express()

app.use(helmet())
app.use(cors())
app.use(express.json())

app.get('/', (req, res) => {
    res.status(200).json({
        message: 'CircleUp Location Service is running'
    })
})

app.get('/health',(req,res)=>{
    res.status(200).json({
        status:'ok'
    })
})

app.get('/db-test', async (req, res) => {
    try {
        const { data, error } = await supabase
            .from('connection_test')
            .select('*')

        if (error) {
            throw error
        }

        res.status(200).json({
            message: 'Database connection successful',
            data: data
        })

    } catch (error) {
        console.error(error)

        res.status(500).json({
            message: 'Database connection failed',
        })
    }
})

export default app;